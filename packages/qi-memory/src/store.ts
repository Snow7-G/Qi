// P-0001, D-0001, F-0002
import { randomUUID } from "node:crypto";
import {
  decodeVector,
  encodeVector,
  estimateTokens,
  hashNormalizedText,
  normalizeVector,
  readVectorSpaceMeta,
  reindexEmbeddings,
  SqliteDatabase,
  verifyVectorSpaceMeta,
  type EmbeddingProvider,
  type SqlMigration,
  type VectorSpaceMeta,
} from "@qi/local-ai";
import type { MemoryItemRecord, MemoryItemState, MemoryOpAction, RawExcerptInput, StoredRawExcerpt } from "./types.js";

const MEMORY_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS raw_excerpts (
        excerpt_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        token_est INTEGER NOT NULL,
        is_tool_output INTEGER NOT NULL,
        entry_id TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE(session_id, turn_index, role, content_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_raw_excerpts_session ON raw_excerpts(session_id, turn_index);

      CREATE TABLE IF NOT EXISTS memory_items (
        item_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        embedding BLOB NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('active', 'deleted')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_turn_index INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_items_session_state ON memory_items(session_id, state);

      CREATE TABLE IF NOT EXISTS memory_item_excerpts (
        item_id TEXT NOT NULL REFERENCES memory_items(item_id) ON DELETE CASCADE,
        excerpt_id TEXT NOT NULL REFERENCES raw_excerpts(excerpt_id) ON DELETE CASCADE,
        linked_at INTEGER NOT NULL,
        PRIMARY KEY (item_id, excerpt_id)
      );
      CREATE INDEX IF NOT EXISTS idx_memory_item_excerpts_item ON memory_item_excerpts(item_id);

      CREATE TABLE IF NOT EXISTS memory_ops_log (
        op_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_item_id TEXT,
        reason TEXT,
        payload_json TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_ops_log_session ON memory_ops_log(session_id, created_at);
    `,
  },
];

export interface MemoryStore {
  getVectorMeta(): VectorSpaceMeta | null;
  verifyVectorSpace(
    provider: EmbeddingProvider,
    defaults?: { readonly threshold: number; readonly calibrationVersion: string; readonly nowMs?: number },
  ): VectorSpaceMeta;
  reindexAll(
    provider: EmbeddingProvider,
    threshold: number,
    calibrationVersion: string,
    nowMs: number,
  ): Promise<{ readonly reindexedCount: number; readonly meta: VectorSpaceMeta }>;
  insertRawExcerpts(sessionId: string, inputs: readonly RawExcerptInput[], nowMs: number): StoredRawExcerpt[];
  getActiveItems(sessionId: string, expectedDim: number): MemoryItemRecord[];
  getActiveItemById(sessionId: string, itemId: string, expectedDim: number): MemoryItemRecord | null;
  addItem(
    sessionId: string,
    summary: string,
    embedding: Float32Array,
    lastTurnIndex: number,
    excerptIds: readonly string[],
    nowMs: number,
  ): MemoryItemRecord | null;
  updateItem(
    sessionId: string,
    itemId: string,
    summary: string,
    embedding: Float32Array,
    lastTurnIndex: number,
    excerptIds: readonly string[],
    nowMs: number,
  ): MemoryItemRecord | null;
  deleteItem(sessionId: string, itemId: string, nowMs: number): boolean;
  getLinkedExcerpts(sessionId: string, itemId: string): StoredRawExcerpt[];
  logOp(
    sessionId: string,
    action: MemoryOpAction | "REJECTED_MALFORMED",
    targetItemId: string | null,
    reason: string | null,
    payload: unknown,
    nowMs: number,
  ): void;
  getOpsLog(sessionId: string): Array<{
    readonly opId: string;
    readonly action: string;
    readonly targetItemId: string | null;
    readonly reason: string | null;
    readonly createdAt: number;
  }>;
  clearSession(sessionId: string): void;
  integrityCheck(): boolean;
  close(): void;
}

function rowToExcerpt(row: Record<string, unknown>): StoredRawExcerpt {
  return {
    excerptId: String(row.excerpt_id),
    sessionId: String(row.session_id),
    turnIndex: Number(row.turn_index),
    role: String(row.role) as StoredRawExcerpt["role"],
    content: String(row.content),
    contentHash: String(row.content_hash),
    tokenEst: Number(row.token_est),
    isToolOutput: Number(row.is_tool_output) === 1,
    entryId: row.entry_id === null || row.entry_id === undefined ? null : String(row.entry_id),
    createdAt: Number(row.created_at),
  };
}

function rowToItem(row: Record<string, unknown>, expectedDim: number): MemoryItemRecord {
  return {
    itemId: String(row.item_id),
    sessionId: String(row.session_id),
    summary: String(row.summary),
    embedding: decodeVector(row.embedding as Uint8Array, expectedDim),
    state: String(row.state) as MemoryItemState,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    lastTurnIndex: Number(row.last_turn_index),
  };
}

export class SqliteMemoryStore implements MemoryStore {
  private readonly db: SqliteDatabase;

  constructor(dbPath: string, nowMs = Date.now()) {
    this.db = new SqliteDatabase(dbPath);
    this.db.migrate(MEMORY_MIGRATIONS, nowMs);
  }

  getVectorMeta(): VectorSpaceMeta | null {
    return readVectorSpaceMeta(this.db);
  }

  verifyVectorSpace(
    provider: EmbeddingProvider,
    defaults?: { readonly threshold: number; readonly calibrationVersion: string; readonly nowMs?: number },
  ): VectorSpaceMeta {
    return verifyVectorSpaceMeta(this.db, provider, defaults);
  }

  reindexAll(
    provider: EmbeddingProvider,
    threshold: number,
    calibrationVersion: string,
    nowMs: number,
  ): Promise<{ readonly reindexedCount: number; readonly meta: VectorSpaceMeta }> {
    return reindexEmbeddings(this.db, provider, {
      loadSources: () =>
        this.db
          .prepare("SELECT item_id, summary FROM memory_items")
          .all()
          .map((r) => ({ id: String(r.item_id), text: String(r.summary) })),
      writeEmbedding: (id, blob) => {
        this.db.prepare("UPDATE memory_items SET embedding = ? WHERE item_id = ?").run(blob, id);
      },
      threshold,
      calibrationVersion,
      nowMs,
    });
  }

  insertRawExcerpts(sessionId: string, inputs: readonly RawExcerptInput[], nowMs: number): StoredRawExcerpt[] {
    return this.db.runInTransaction(() => {
      const results: StoredRawExcerpt[] = [];
      for (const input of inputs) {
        const contentHash = hashNormalizedText(input.content);
        const existing = this.db
          .prepare(
            "SELECT * FROM raw_excerpts WHERE session_id = ? AND turn_index = ? AND role = ? AND content_hash = ?",
          )
          .get(sessionId, input.turnIndex, input.role, contentHash);
        if (existing) {
          results.push(rowToExcerpt(existing));
          continue;
        }
        const excerptId = `ex_${randomUUID()}`;
        const tokenEst = estimateTokens(input.content);
        const isToolOutput = input.isToolOutput ?? input.role === "tool";
        this.db
          .prepare(
            `INSERT INTO raw_excerpts
              (excerpt_id, session_id, turn_index, role, content, content_hash, token_est, is_tool_output, entry_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            excerptId,
            sessionId,
            input.turnIndex,
            input.role,
            input.content,
            contentHash,
            tokenEst,
            isToolOutput ? 1 : 0,
            input.entryId ?? null,
            nowMs,
          );
        results.push({
          excerptId,
          sessionId,
          turnIndex: input.turnIndex,
          role: input.role,
          content: input.content,
          contentHash,
          tokenEst,
          isToolOutput,
          entryId: input.entryId ?? null,
          createdAt: nowMs,
        });
      }
      return results;
    });
  }

  getActiveItems(sessionId: string, expectedDim: number): MemoryItemRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM memory_items WHERE session_id = ? AND state = 'active' ORDER BY last_turn_index DESC")
      .all(sessionId);
    return rows.map((row) => rowToItem(row, expectedDim));
  }

  getActiveItemById(sessionId: string, itemId: string, expectedDim: number): MemoryItemRecord | null {
    const row = this.db
      .prepare("SELECT * FROM memory_items WHERE session_id = ? AND item_id = ? AND state = 'active'")
      .get(sessionId, itemId);
    return row ? rowToItem(row, expectedDim) : null;
  }

  addItem(
    sessionId: string,
    summary: string,
    embedding: Float32Array,
    lastTurnIndex: number,
    excerptIds: readonly string[],
    nowMs: number,
  ): MemoryItemRecord | null {
    const norm = normalizeVector(embedding);
    const itemId = `mem_${randomUUID()}`;
    return this.db.runInTransaction(() => {
      const validIds: string[] = [];
      for (const excerptId of excerptIds) {
        const owns = this.db
          .prepare("SELECT excerpt_id FROM raw_excerpts WHERE excerpt_id = ? AND session_id = ?")
          .get(excerptId, sessionId);
        if (owns) validIds.push(excerptId);
      }
      if (validIds.length === 0) {
        return null;
      }
      this.db
        .prepare(
          `INSERT INTO memory_items
            (item_id, session_id, summary, embedding, state, created_at, updated_at, last_turn_index)
           VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .run(itemId, sessionId, summary, encodeVector(norm), nowMs, nowMs, lastTurnIndex);
      for (const excerptId of validIds) {
        this.db
          .prepare(
            "INSERT OR IGNORE INTO memory_item_excerpts (item_id, excerpt_id, linked_at) VALUES (?, ?, ?)",
          )
          .run(itemId, excerptId, nowMs);
      }
      return {
        itemId,
        sessionId,
        summary,
        embedding: norm,
        state: "active",
        createdAt: nowMs,
        updatedAt: nowMs,
        lastTurnIndex,
      };
    });
  }

  updateItem(
    sessionId: string,
    itemId: string,
    summary: string,
    embedding: Float32Array,
    lastTurnIndex: number,
    excerptIds: readonly string[],
    nowMs: number,
  ): MemoryItemRecord | null {
    const norm = normalizeVector(embedding);
    return this.db.runInTransaction(() => {
      const existing = this.db
        .prepare("SELECT created_at, last_turn_index FROM memory_items WHERE session_id = ? AND item_id = ? AND state = 'active'")
        .get(sessionId, itemId);
      if (!existing) return null;
      const mergedTurn = Math.max(Number(existing.last_turn_index), lastTurnIndex);
      this.db
        .prepare(
          "UPDATE memory_items SET summary = ?, embedding = ?, updated_at = ?, last_turn_index = ? WHERE session_id = ? AND item_id = ? AND state = 'active'",
        )
        .run(summary, encodeVector(norm), nowMs, mergedTurn, sessionId, itemId);
      for (const excerptId of excerptIds) {
        const owns = this.db
          .prepare("SELECT excerpt_id FROM raw_excerpts WHERE excerpt_id = ? AND session_id = ?")
          .get(excerptId, sessionId);
        if (owns) {
          this.db
            .prepare(
              "INSERT OR IGNORE INTO memory_item_excerpts (item_id, excerpt_id, linked_at) VALUES (?, ?, ?)",
            )
            .run(itemId, excerptId, nowMs);
        }
      }
      return {
        itemId,
        sessionId,
        summary,
        embedding: norm,
        state: "active",
        createdAt: Number(existing.created_at),
        updatedAt: nowMs,
        lastTurnIndex: mergedTurn,
      };
    });
  }

  deleteItem(sessionId: string, itemId: string, nowMs: number): boolean {
    const result = this.db
      .prepare(
        "UPDATE memory_items SET state = 'deleted', updated_at = ? WHERE session_id = ? AND item_id = ? AND state = 'active'",
      )
      .run(nowMs, sessionId, itemId);
    return Number(result.changes) > 0;
  }

  getLinkedExcerpts(sessionId: string, itemId: string): StoredRawExcerpt[] {
    const rows = this.db
      .prepare(
        `SELECT r.* FROM raw_excerpts r
         INNER JOIN memory_item_excerpts l ON l.excerpt_id = r.excerpt_id
         INNER JOIN memory_items m ON m.item_id = l.item_id
         WHERE m.session_id = ? AND r.session_id = ? AND m.item_id = ?
         ORDER BY r.turn_index ASC, r.created_at ASC`,
      )
      .all(sessionId, sessionId, itemId);
    return rows.map(rowToExcerpt);
  }

  logOp(
    sessionId: string,
    action: MemoryOpAction | "REJECTED_MALFORMED",
    targetItemId: string | null,
    reason: string | null,
    payload: unknown,
    nowMs: number,
  ): void {
    this.db
      .prepare(
        "INSERT INTO memory_ops_log (op_id, session_id, action, target_item_id, reason, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(`op_${randomUUID()}`, sessionId, action, targetItemId, reason, payload === undefined ? null : JSON.stringify(payload), nowMs);
  }

  getOpsLog(sessionId: string): Array<{
    readonly opId: string;
    readonly action: string;
    readonly targetItemId: string | null;
    readonly reason: string | null;
    readonly createdAt: number;
  }> {
    return this.db
      .prepare("SELECT op_id, action, target_item_id, reason, created_at FROM memory_ops_log WHERE session_id = ? ORDER BY created_at ASC")
      .all(sessionId)
      .map((r) => ({
        opId: String(r.op_id),
        action: String(r.action),
        targetItemId: r.target_item_id === null ? null : String(r.target_item_id),
        reason: r.reason === null ? null : String(r.reason),
        createdAt: Number(r.created_at),
      }));
  }

  clearSession(sessionId: string): void {
    this.db.runInTransaction(() => {
      this.db.prepare("DELETE FROM memory_items WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM raw_excerpts WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM memory_ops_log WHERE session_id = ?").run(sessionId);
    });
  }

  integrityCheck(): boolean {
    return this.db.integrityCheck();
  }

  close(): void {
    this.db.close();
  }
}
