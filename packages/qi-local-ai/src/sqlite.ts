// P-0001, D-0001, F-0001
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";

export type SqlParam = string | number | Uint8Array | null;

export interface SqlStatement {
  run(...params: SqlParam[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: SqlParam[]): Record<string, unknown> | undefined;
  all(...params: SqlParam[]): Record<string, unknown>[];
}

interface RawDatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (location: string) => RawDatabaseSync;
}

const require = createRequire(import.meta.url);

function loadNodeSqlite(): NodeSqliteModule {
  return require("node:sqlite") as NodeSqliteModule;
}

export interface SqlMigration {
  readonly version: number;
  readonly sql: string;
}

export class SqliteDatabase {
  private readonly db: RawDatabaseSync;
  private closed = false;
  private transactionDepth = 0;

  constructor(readonly dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    const sqlite = loadNodeSqlite();
    this.db = new sqlite.DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);",
    );
  }

  exec(sql: string): void {
    this.assertOpen();
    this.db.exec(sql);
  }

  prepare(sql: string): SqlStatement {
    this.assertOpen();
    return this.db.prepare(sql);
  }

  runInTransaction<T>(fn: () => T): T {
    this.assertOpen();
    const isOuter = this.transactionDepth === 0;
    const savepoint = `sp_${this.transactionDepth}`;
    if (isOuter) {
      this.db.exec("BEGIN IMMEDIATE;");
    } else {
      this.db.exec(`SAVEPOINT ${savepoint};`);
    }
    this.transactionDepth += 1;
    let exited = false;
    const leaveDepth = () => {
      if (!exited) {
        exited = true;
        this.transactionDepth = Math.max(0, this.transactionDepth - 1);
      }
    };
    try {
      const result = fn();
      if (isOuter) {
        this.db.exec("COMMIT;");
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
      }
      leaveDepth();
      return result;
    } catch (error) {
      leaveDepth();
      try {
        if (isOuter) {
          this.db.exec("ROLLBACK;");
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
          this.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
        }
      } catch {
        void 0;
      }
      throw error;
    }
  }

  migrate(migrations: readonly SqlMigration[], nowMs = Date.now()): void {
    this.assertOpen();
    const sorted = [...migrations].sort((a, b) => a.version - b.version);
    const currentRaw = this.getMeta("schema_version");
    const current = currentRaw ? Number(currentRaw) : 0;
    for (const migration of sorted) {
      if (migration.version <= current) continue;
      this.runInTransaction(() => {
        this.db.exec(migration.sql);
        this.setMeta("schema_version", String(migration.version), nowMs);
      });
    }
  }

  getMeta(key: string): string | null {
    this.assertOpen();
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row && typeof row.value === "string" ? row.value : null;
  }

  setMeta(key: string, value: string, nowMs = Date.now()): void {
    this.assertOpen();
    this.db
      .prepare(
        "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .run(key, value, nowMs);
  }

  integrityCheck(): boolean {
    this.assertOpen();
    const row = this.db.prepare("PRAGMA integrity_check;").get();
    return Boolean(row && row.integrity_check === "ok");
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error(`SqliteDatabase is closed (${this.dbPath})`);
    }
  }
}
