// P-0001, D-0001, F-0003
import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "@qi/local-ai";
import type {
  ArbitrationRecord,
  ArbitrationStatus,
  DialogueTurnInput,
  GateLogRecord,
  InitMountState,
  SessionStateRecord,
} from "./types.js";

export function insertGateLogRow(db: SqliteDatabase, log: GateLogRecord): void {
  db.prepare(
    `INSERT INTO gate_logs (id, session_id, stage, input_hash, scores_json, decision, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(log.id, log.sessionId, log.stage, log.inputHash, log.scoresJson, log.decision, log.reason, log.createdAt);
}

export function listGateLogRows(db: SqliteDatabase, sessionId?: string): GateLogRecord[] {
  const rows = sessionId
    ? db.prepare("SELECT * FROM gate_logs WHERE session_id = ? ORDER BY created_at ASC").all(sessionId)
    : db.prepare("SELECT * FROM gate_logs ORDER BY created_at ASC").all();
  return rows.map((row) => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    stage: String(row.stage),
    inputHash: String(row.input_hash),
    scoresJson: String(row.scores_json),
    decision: String(row.decision),
    reason: String(row.reason),
    createdAt: Number(row.created_at),
  }));
}

export function enqueueArbitrationRow(db: SqliteDatabase, record: ArbitrationRecord): void {
  db.prepare(
    `INSERT INTO arbitration_queue (id, src_node_id, dst_node_id, reason, status, created_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(record.id, record.srcNodeId, record.dstNodeId, record.reason, record.status, record.createdAt, record.resolvedAt);
}

export function listArbitrationRows(db: SqliteDatabase, status?: ArbitrationStatus): ArbitrationRecord[] {
  const rows = status
    ? db.prepare("SELECT * FROM arbitration_queue WHERE status = ? ORDER BY created_at ASC").all(status)
    : db.prepare("SELECT * FROM arbitration_queue ORDER BY created_at ASC").all();
  return rows.map((row) => ({
    id: String(row.id),
    srcNodeId: String(row.src_node_id),
    dstNodeId: String(row.dst_node_id),
    reason: String(row.reason),
    status: row.status as ArbitrationStatus,
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : Number(row.resolved_at),
  }));
}

export function resolveArbitrationRow(
  db: SqliteDatabase,
  id: string,
  status: "resolved" | "dismissed",
  nowMs: number,
): boolean {
  const res = db
    .prepare("UPDATE arbitration_queue SET status = ?, resolved_at = ? WHERE id = ? AND status = 'open'")
    .run(status, nowMs, id);
  return Number(res.changes) > 0;
}

export function getSessionStateRow(db: SqliteDatabase, sessionId: string): SessionStateRecord | null {
  const row = db.prepare("SELECT * FROM session_state WHERE session_id = ?").get(sessionId);
  if (!row) return null;
  return {
    sessionId: String(row.session_id),
    lastDreamedTurnRef: row.last_dreamed_turn_ref === null ? null : String(row.last_dreamed_turn_ref),
    pendingTurns: Number(row.pending_turns),
    lastActivityAt: Number(row.last_activity_at),
    initMountState: row.init_mount_state as InitMountState,
    emptyMountAttempts: Number(row.empty_mount_attempts),
  };
}

export function upsertSessionStateRow(db: SqliteDatabase, state: SessionStateRecord): void {
  db.prepare(
    `INSERT INTO session_state
     (session_id, last_dreamed_turn_ref, pending_turns, last_activity_at, init_mount_state, empty_mount_attempts)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       last_dreamed_turn_ref = excluded.last_dreamed_turn_ref,
       pending_turns = excluded.pending_turns,
       last_activity_at = excluded.last_activity_at,
       init_mount_state = excluded.init_mount_state,
       empty_mount_attempts = excluded.empty_mount_attempts`,
  ).run(
    state.sessionId,
    state.lastDreamedTurnRef,
    state.pendingTurns,
    state.lastActivityAt,
    state.initMountState,
    state.emptyMountAttempts,
  );
}

export function checkLeafAccessibleToSession(db: SqliteDatabase, uuid: string, sessionId: string): boolean {
  const hookId = `session:${sessionId}`;
  const directHook = db
    .prepare("SELECT 1 FROM node_hooks WHERE node_id = ? AND hook_id = ? LIMIT 1")
    .get(uuid, hookId);
  if (directHook) return true;
  const conflictAccessible = db
    .prepare(
      `SELECT 1 FROM knowledge_edges ke
       INNER JOIN node_hooks nh ON (nh.node_id = ke.src_id OR nh.node_id = ke.dst_id)
       WHERE ke.edge_type = 'CONFLICTS_WITH' AND ke.dst_kind = 'knowledge'
         AND (ke.src_id = ? OR ke.dst_id = ?) AND nh.hook_id = ?
       LIMIT 1`,
    )
    .get(uuid, uuid, hookId);
  if (conflictAccessible) return true;
  const ownRawFact = db
    .prepare("SELECT 1 FROM raw_facts WHERE id = ? AND session_id = ? LIMIT 1")
    .get(uuid, sessionId);
  if (ownRawFact) return true;
  const derivedRawFact = db
    .prepare(
      `SELECT 1 FROM knowledge_edges ke
       INNER JOIN node_hooks nh ON nh.node_id = ke.src_id
       WHERE ke.edge_type = 'DERIVED_FROM' AND ke.dst_kind = 'raw_fact'
         AND ke.dst_id = ? AND nh.hook_id = ?
       LIMIT 1`,
    )
    .get(uuid, hookId);
  return Boolean(derivedRawFact);
}

export function enqueuePendingDreamRow(
  db: SqliteDatabase,
  sessionId: string,
  turn: DialogueTurnInput,
  nowMs: number,
): void {
  db.prepare(
    "INSERT INTO pending_dream_turns (id, session_id, turn_ref, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(`pdt_${randomUUID()}`, sessionId, turn.turnRef, JSON.stringify(turn), nowMs);
}

export function dequeuePendingDreamRows(db: SqliteDatabase, sessionId: string): DialogueTurnInput[] {
  return db.runInTransaction(() => {
    const rows = db
      .prepare("SELECT id, payload_json FROM pending_dream_turns WHERE session_id = ? ORDER BY created_at ASC")
      .all(sessionId);
    if (rows.length === 0) return [];
    db.prepare("DELETE FROM pending_dream_turns WHERE session_id = ?").run(sessionId);
    return rows.map((r) => JSON.parse(String(r.payload_json)) as DialogueTurnInput);
  });
}

export function countPendingDreamRows(db: SqliteDatabase, sessionId: string): number {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM pending_dream_turns WHERE session_id = ?").get(sessionId);
  return row ? Number(row.cnt) : 0;
}

export function listPendingDreamSessions(db: SqliteDatabase): string[] {
  return db
    .prepare("SELECT DISTINCT session_id FROM pending_dream_turns")
    .all()
    .map((r) => String(r.session_id));
}
