// P-0001, D-0001, F-0003
import { randomUUID } from "node:crypto";
import { SqliteDatabase, encodeVector, hashNormalizedText } from "@qi/local-ai";
import {
  checkLeafAccessibleToSession,
  countPendingDreamRows,
  dequeuePendingDreamRows,
  enqueueArbitrationRow,
  enqueuePendingDreamRow,
  getSessionStateRow,
  insertGateLogRow,
  listArbitrationRows,
  listGateLogRows,
  listPendingDreamSessions,
  resolveArbitrationRow,
  upsertSessionStateRow,
} from "./store-ops.js";
import {
  ALLOWED_TRANSITIONS,
  KNOWLEDGE_MIGRATIONS,
  rowToEdge,
  rowToNode,
  rowToRawFact,
} from "./store-schema.js";
import type {
  ArbitrationRecord,
  ArbitrationStatus,
  ContentBlob,
  CoolingState,
  DialogueTurnInput,
  GateLogRecord,
  HookRole,
  InitMountState,
  KnowledgeEdgeRecord,
  KnowledgeEdgeType,
  KnowledgeNodeRecord,
  KnowledgeState,
  KnowledgeStore,
  NodeHookRecord,
  RawFactRecord,
  RawFactType,
  RollbackResult,
  SessionStateRecord,
} from "./types.js";

export class SqliteKnowledgeStore implements KnowledgeStore {
  private readonly db: SqliteDatabase;

  constructor(dbPath: string) {
    this.db = new SqliteDatabase(dbPath);
    this.db.migrate(KNOWLEDGE_MIGRATIONS);
  }

  getMeta(key: string): string | null { return this.db.getMeta(key); }
  setMeta(key: string, value: string, nowMs: number): void { this.db.setMeta(key, value, nowMs); }
  runInTransaction<T>(fn: () => T): T { return this.db.runInTransaction(fn); }
  integrityCheck(): boolean { return this.db.integrityCheck(); }
  close(): void { this.db.close(); }

  putContentBlob(content: string, nowMs: number): ContentBlob {
    const contentHash = hashNormalizedText(content);
    const existing = this.db
      .prepare("SELECT blob_id, content, content_hash, char_len, created_at FROM content_blobs WHERE content_hash = ?")
      .get(contentHash);
    if (existing) {
      return {
        blobId: String(existing.blob_id),
        content: String(existing.content),
        contentHash: String(existing.content_hash),
        charLen: Number(existing.char_len),
        createdAt: Number(existing.created_at),
      };
    }
    const blobId = `blob_${randomUUID()}`;
    this.db
      .prepare(
        "INSERT INTO content_blobs (blob_id, content, content_hash, char_len, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(blobId, content, contentHash, content.length, nowMs);
    return { blobId, content, contentHash, charLen: content.length, createdAt: nowMs };
  }

  getContentBlob(blobId: string): ContentBlob | null {
    const row = this.db
      .prepare("SELECT blob_id, content, content_hash, char_len, created_at FROM content_blobs WHERE blob_id = ?")
      .get(blobId);
    if (!row) return null;
    return {
      blobId: String(row.blob_id),
      content: String(row.content),
      contentHash: String(row.content_hash),
      charLen: Number(row.char_len),
      createdAt: Number(row.created_at),
    };
  }

  insertRawFact(input: {
    readonly id: string;
    readonly blobId: string;
    readonly sessionId: string;
    readonly turnRef: string;
    readonly rawFactType: RawFactType;
    readonly contentHash: string;
    readonly coolingState: CoolingState;
    readonly createdAt: number;
    readonly coolAfter: number;
  }): RawFactRecord {
    this.db
      .prepare(
        `INSERT INTO raw_facts
         (id, blob_id, session_id, turn_ref, raw_fact_type, content_hash, cooling_state, created_at, cool_after)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.blobId,
        input.sessionId,
        input.turnRef,
        input.rawFactType,
        input.contentHash,
        input.coolingState,
        input.createdAt,
        input.coolAfter,
      );
    return { ...input };
  }

  findRawFactByKey(sessionId: string, turnRef: string, contentHash: string): RawFactRecord | null {
    const row = this.db
      .prepare("SELECT * FROM raw_facts WHERE session_id = ? AND turn_ref = ? AND content_hash = ?")
      .get(sessionId, turnRef, contentHash);
    return row ? rowToRawFact(row) : null;
  }

  getRawFact(id: string): RawFactRecord | null {
    const row = this.db.prepare("SELECT * FROM raw_facts WHERE id = ?").get(id);
    return row ? rowToRawFact(row) : null;
  }

  coolRawFacts(nowMs: number): { readonly toWarm: number; readonly toCold: number } {
    return this.db.runInTransaction(() => {
      const warmRes = this.db
        .prepare("UPDATE raw_facts SET cooling_state = 'warm' WHERE cooling_state = 'hot' AND cool_after <= ?")
        .run(nowMs);
      const coldCutoff = nowMs - 30 * 24 * 60 * 60 * 1000;
      const coldRes = this.db
        .prepare("UPDATE raw_facts SET cooling_state = 'cold' WHERE cooling_state = 'warm' AND cool_after <= ?")
        .run(coldCutoff);
      return { toWarm: Number(warmRes.changes), toCold: Number(coldRes.changes) };
    });
  }

  insertKnowledgeNode(node: KnowledgeNodeRecord): void {
    this.db
      .prepare(
        `INSERT INTO knowledge_nodes
         (id, kind, state, title, summary, blob_id, embedding, hit_count, valid_from, valid_to, created_at, updated_at, source_trigger)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        node.id,
        node.kind,
        node.state,
        node.title,
        node.summary,
        node.blobId,
        encodeVector(node.embedding),
        node.hitCount,
        node.validFrom,
        node.validTo,
        node.createdAt,
        node.updatedAt,
        node.sourceTrigger,
      );
  }

  getKnowledgeNode(id: string): KnowledgeNodeRecord | null {
    const row = this.db.prepare("SELECT * FROM knowledge_nodes WHERE id = ?").get(id);
    return row ? rowToNode(row) : null;
  }

  updateKnowledgeNodeContent(input: {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly blobId: string;
    readonly embedding: Float32Array;
    readonly validFrom?: number;
    readonly updatedAt: number;
  }): void {
    const current = this.getKnowledgeNode(input.id);
    if (!current) throw new Error(`Knowledge node not found: ${input.id}`);
    if (current.state !== "draft") {
      throw new Error(`Immutable ${current.state} knowledge node cannot be modified in place: ${input.id}`);
    }
    const nextValidFrom = input.validFrom ?? current.validFrom;
    this.db
      .prepare(
        "UPDATE knowledge_nodes SET title = ?, summary = ?, blob_id = ?, embedding = ?, valid_from = ?, updated_at = ? WHERE id = ?",
      )
      .run(input.title, input.summary, input.blobId, encodeVector(input.embedding), nextValidFrom, input.updatedAt, input.id);
  }

  transitionNodeState(
    id: string,
    toState: KnowledgeState,
    nowMs: number,
    validTo?: number | null,
  ): void {
    const current = this.getKnowledgeNode(id);
    if (!current) throw new Error(`Knowledge node not found: ${id}`);
    if (current.state === toState) return;
    if (!ALLOWED_TRANSITIONS[current.state].has(toState)) {
      throw new Error(`Invalid state transition ${current.state} -> ${toState} for ${id}`);
    }
    if (validTo !== undefined) {
      this.db
        .prepare("UPDATE knowledge_nodes SET state = ?, valid_to = ?, updated_at = ? WHERE id = ?")
        .run(toState, validTo, nowMs, id);
    } else {
      this.db
        .prepare("UPDATE knowledge_nodes SET state = ?, updated_at = ? WHERE id = ?")
        .run(toState, nowMs, id);
    }
  }

  incrementHitCount(ids: readonly string[], nowMs: number): void {
    if (ids.length === 0) return;
    this.db.runInTransaction(() => {
      const stmt = this.db.prepare("UPDATE knowledge_nodes SET hit_count = hit_count + 1, updated_at = ? WHERE id = ?");
      for (const id of ids) stmt.run(nowMs, id);
    });
  }

  listNodesByStates(states: readonly KnowledgeState[]): KnowledgeNodeRecord[] {
    if (states.length === 0) return [];
    const ph = states.map(() => "?").join(", ");
    return this.db
      .prepare(`SELECT * FROM knowledge_nodes WHERE state IN (${ph}) ORDER BY updated_at DESC`)
      .all(...states)
      .map(rowToNode);
  }

  getSubgraphNodes(hookId: string, states: readonly KnowledgeState[]): KnowledgeNodeRecord[] {
    if (states.length === 0) return [];
    const ph = states.map(() => "?").join(", ");
    return this.db
      .prepare(
        `SELECT DISTINCT kn.* FROM knowledge_nodes kn
         INNER JOIN node_hooks nh ON nh.node_id = kn.id
         WHERE nh.hook_id = ? AND kn.state IN (${ph})
         ORDER BY kn.updated_at DESC`,
      )
      .all(hookId, ...states)
      .map(rowToNode);
  }

  countSubgraphNodes(hookId: string, states: readonly KnowledgeState[]): number {
    if (states.length === 0) return 0;
    const ph = states.map(() => "?").join(", ");
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT kn.id) AS cnt FROM knowledge_nodes kn
         INNER JOIN node_hooks nh ON nh.node_id = kn.id
         WHERE nh.hook_id = ? AND kn.state IN (${ph})`,
      )
      .get(hookId, ...states);
    return row ? Number(row.cnt) : 0;
  }

  insertEdge(edge: KnowledgeEdgeRecord): void {
    if (edge.edgeType === "DERIVED_FROM") {
      if (edge.dstKind !== "raw_fact") throw new Error("DERIVED_FROM must target a raw_fact");
      if (!this.getRawFact(edge.dstId)) throw new Error(`DERIVED_FROM target missing: ${edge.dstId}`);
    } else {
      if (edge.dstKind !== "knowledge") throw new Error(`${edge.edgeType} must target a knowledge node`);
      if (edge.srcId === edge.dstId) throw new Error(`Self-loop edge rejected: ${edge.srcId}`);
      if (!this.getKnowledgeNode(edge.dstId)) throw new Error(`Edge target missing: ${edge.dstId}`);
    }
    this.db
      .prepare(
        `INSERT INTO knowledge_edges (id, src_id, dst_id, edge_type, dst_kind, created_at, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(edge.id, edge.srcId, edge.dstId, edge.edgeType, edge.dstKind, edge.createdAt, edge.metadataJson);
  }

  listEdgesForNodes(
    nodeIds: readonly string[],
    edgeTypes?: readonly KnowledgeEdgeType[],
  ): KnowledgeEdgeRecord[] {
    if (nodeIds.length === 0) return [];
    const idPh = nodeIds.map(() => "?").join(", ");
    if (edgeTypes && edgeTypes.length > 0) {
      const typePh = edgeTypes.map(() => "?").join(", ");
      return this.db
        .prepare(
          `SELECT * FROM knowledge_edges
           WHERE (src_id IN (${idPh}) OR dst_id IN (${idPh})) AND edge_type IN (${typePh})`,
        )
        .all(...nodeIds, ...nodeIds, ...edgeTypes)
        .map(rowToEdge);
    }
    return this.db
      .prepare(`SELECT * FROM knowledge_edges WHERE src_id IN (${idPh}) OR dst_id IN (${idPh})`)
      .all(...nodeIds, ...nodeIds)
      .map(rowToEdge);
  }

  addNodeHook(nodeId: string, hookId: string, role: HookRole, nowMs: number): boolean {
    const res = this.db
      .prepare("INSERT OR IGNORE INTO node_hooks (node_id, hook_id, role, created_at) VALUES (?, ?, ?, ?)")
      .run(nodeId, hookId, role, nowMs);
    return Number(res.changes) > 0;
  }

  listNodeHooks(nodeId: string): NodeHookRecord[] {
    return this.db
      .prepare("SELECT node_id, hook_id, role, created_at FROM node_hooks WHERE node_id = ? ORDER BY created_at ASC")
      .all(nodeId)
      .map((row) => ({
        nodeId: String(row.node_id),
        hookId: String(row.hook_id),
        role: row.role as HookRole,
        createdAt: Number(row.created_at),
      }));
  }

  countIndependentProducedSessions(nodeId: string): number {
    const lineageIds = new Set<string>([nodeId]);
    const queue = [nodeId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const ancestorRows = this.db
        .prepare("SELECT dst_id FROM knowledge_edges WHERE src_id = ? AND edge_type = 'REFINES' AND dst_kind = 'knowledge'")
        .all(current);
      for (const row of ancestorRows) {
        const dstId = String(row.dst_id);
        if (!lineageIds.has(dstId)) {
          lineageIds.add(dstId);
          queue.push(dstId);
        }
      }
    }
    const producedRows = this.db
      .prepare("SELECT hook_id, created_at FROM node_hooks WHERE node_id = ? AND role = 'produced'")
      .all(nodeId);
    const lineageArray = [...lineageIds];
    const ph = lineageArray.map(() => "?").join(", ");
    const independentHooks = new Set<string>();
    for (const row of producedRows) {
      const hookId = String(row.hook_id);
      const producedAt = Number(row.created_at);
      const recalledPrior = this.db
        .prepare(
          `SELECT 1 FROM node_hooks
           WHERE hook_id = ? AND role = 'recalled' AND node_id IN (${ph}) AND created_at <= ?
           LIMIT 1`,
        )
        .get(hookId, ...lineageArray, producedAt);
      if (!recalledPrior) independentHooks.add(hookId);
    }
    return independentHooks.size;
  }

  rollbackProducedHooks(hookId: string, nowMs: number): RollbackResult {
    return this.db.runInTransaction(() => {
      const producedNodes = this.db
        .prepare("SELECT DISTINCT node_id FROM node_hooks WHERE hook_id = ? AND role = 'produced'")
        .all(hookId)
        .map((r) => String(r.node_id));
      const delRes = this.db
        .prepare("DELETE FROM node_hooks WHERE hook_id = ? AND role = 'produced'")
        .run(hookId);
      const collapsedNodeIds: string[] = [];
      const preservedNodeIds: string[] = [];
      for (const nodeId of producedNodes) {
        const remaining = this.db
          .prepare("SELECT COUNT(*) AS cnt FROM node_hooks WHERE node_id = ? AND role = 'produced'")
          .get(nodeId);
        if ((remaining ? Number(remaining.cnt) : 0) === 0) {
          const node = this.getKnowledgeNode(nodeId);
          if (node && ALLOWED_TRANSITIONS[node.state].has("collapsed")) {
            this.transitionNodeState(nodeId, "collapsed", nowMs);
            const supersededRows = this.db
              .prepare("SELECT dst_id FROM knowledge_edges WHERE src_id = ? AND edge_type = 'SUPERSEDES' AND dst_kind = 'knowledge'")
              .all(nodeId);
            for (const sRow of supersededRows) {
              const predId = String(sRow.dst_id);
              const pred = this.getKnowledgeNode(predId);
              if (!pred || pred.state !== "superseded") continue;
              const activeSuccessor = this.db
                .prepare(
                  `SELECT 1 FROM knowledge_edges ke
                   INNER JOIN knowledge_nodes kn ON kn.id = ke.src_id
                   WHERE ke.dst_id = ? AND ke.edge_type = 'SUPERSEDES' AND ke.dst_kind = 'knowledge'
                     AND kn.state IN ('validated', 'stale')
                   LIMIT 1`,
                )
                .get(predId);
              if (!activeSuccessor) {
                this.db
                  .prepare("UPDATE knowledge_nodes SET state = 'validated', valid_to = NULL, updated_at = ? WHERE id = ?")
                  .run(nowMs, predId);
              }
            }
          }
          collapsedNodeIds.push(nodeId);
        } else {
          preservedNodeIds.push(nodeId);
        }
      }
      return {
        sessionId: hookId.replace(/^session:/, ""),
        removedHooks: Number(delRes.changes),
        collapsedNodeIds,
        preservedNodeIds,
      };
    });
  }

  insertGateLog(log: GateLogRecord): void { insertGateLogRow(this.db, log); }
  listGateLogs(sessionId?: string): GateLogRecord[] { return listGateLogRows(this.db, sessionId); }
  enqueueArbitration(record: ArbitrationRecord): void { enqueueArbitrationRow(this.db, record); }
  listArbitrationQueue(status?: ArbitrationStatus): ArbitrationRecord[] { return listArbitrationRows(this.db, status); }
  resolveArbitration(id: string, status: "resolved" | "dismissed", nowMs: number): boolean {
    return resolveArbitrationRow(this.db, id, status, nowMs);
  }
  getSessionState(sessionId: string): SessionStateRecord | null { return getSessionStateRow(this.db, sessionId); }
  upsertSessionState(state: SessionStateRecord): void { upsertSessionStateRow(this.db, state); }

  listActiveSessionIds(sinceMs: number): string[] {
    return this.db
      .prepare("SELECT session_id FROM session_state WHERE last_activity_at >= ? ORDER BY last_activity_at DESC")
      .all(sinceMs)
      .map((r) => String(r.session_id));
  }

  updateNodeEmbedding(id: string, embedding: Float32Array, nowMs: number): void {
    this.db
      .prepare("UPDATE knowledge_nodes SET embedding = ?, updated_at = ? WHERE id = ?")
      .run(encodeVector(embedding), nowMs, id);
  }

  listAllNodes(): KnowledgeNodeRecord[] {
    return this.db.prepare("SELECT * FROM knowledge_nodes ORDER BY created_at ASC").all().map(rowToNode);
  }

  isLeafAccessibleToSession(uuid: string, sessionId: string): boolean {
    return checkLeafAccessibleToSession(this.db, uuid, sessionId);
  }
  enqueuePendingDreamTurn(sessionId: string, turn: DialogueTurnInput, nowMs: number): void {
    enqueuePendingDreamRow(this.db, sessionId, turn, nowMs);
  }
  dequeuePendingDreamTurns(sessionId: string): DialogueTurnInput[] {
    return dequeuePendingDreamRows(this.db, sessionId);
  }
  countPendingDreamTurns(sessionId: string): number {
    return countPendingDreamRows(this.db, sessionId);
  }
  listSessionsWithPendingDreamTurns(): string[] {
    return listPendingDreamSessions(this.db);
  }
}
