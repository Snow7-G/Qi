// P-0001, D-0001, F-0003
import { decodeVector, type SqlMigration } from "@qi/local-ai";
import type {
  CoolingState,
  EdgeDestinationKind,
  KnowledgeEdgeRecord,
  KnowledgeEdgeType,
  KnowledgeKind,
  KnowledgeNodeRecord,
  KnowledgeState,
  RawFactRecord,
  RawFactType,
  TriggerSource,
} from "./types.js";

export const ALLOWED_TRANSITIONS: Readonly<Record<KnowledgeState, ReadonlySet<KnowledgeState>>> = {
  draft: new Set(["validated", "collapsed"]),
  validated: new Set(["superseded", "stale", "collapsed"]),
  stale: new Set(["validated", "superseded", "collapsed"]),
  superseded: new Set(),
  collapsed: new Set(),
};

export const KNOWLEDGE_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS content_blobs (
        blob_id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL UNIQUE,
        char_len INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS raw_facts (
        id TEXT PRIMARY KEY,
        blob_id TEXT NOT NULL REFERENCES content_blobs(blob_id),
        session_id TEXT NOT NULL,
        turn_ref TEXT NOT NULL,
        raw_fact_type TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        cooling_state TEXT NOT NULL CHECK(cooling_state IN ('hot','warm','cold')),
        created_at INTEGER NOT NULL,
        cool_after INTEGER NOT NULL,
        UNIQUE(session_id, turn_ref, content_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_raw_facts_session ON raw_facts(session_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_raw_facts_cooling ON raw_facts(cooling_state, cool_after);

      CREATE TABLE IF NOT EXISTS knowledge_nodes (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('fact','experience')),
        state TEXT NOT NULL CHECK(state IN ('draft','validated','superseded','stale','collapsed')),
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        blob_id TEXT NOT NULL REFERENCES content_blobs(blob_id),
        embedding BLOB NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        valid_from INTEGER NOT NULL,
        valid_to INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        source_trigger TEXT NOT NULL CHECK(source_trigger IN ('dreaming','explicit_user_correction','human_approval'))
      );
      CREATE INDEX IF NOT EXISTS idx_kn_state ON knowledge_nodes(state);

      CREATE TABLE IF NOT EXISTS knowledge_edges (
        id TEXT PRIMARY KEY,
        src_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
        dst_id TEXT NOT NULL,
        edge_type TEXT NOT NULL CHECK(edge_type IN ('DERIVED_FROM','SUPERSEDES','CONFLICTS_WITH','REFINES','COMPLEMENTS')),
        dst_kind TEXT NOT NULL CHECK(dst_kind IN ('raw_fact','knowledge')),
        created_at INTEGER NOT NULL,
        metadata_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ke_src ON knowledge_edges(src_id, edge_type);
      CREATE INDEX IF NOT EXISTS idx_ke_dst ON knowledge_edges(dst_id, edge_type);

      CREATE TABLE IF NOT EXISTS node_hooks (
        node_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
        hook_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('produced','recalled')),
        created_at INTEGER NOT NULL,
        PRIMARY KEY(node_id, hook_id, role)
      );
      CREATE INDEX IF NOT EXISTS idx_nh_hook ON node_hooks(hook_id, role);

      CREATE TABLE IF NOT EXISTS gate_logs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        stage TEXT NOT NULL,
        input_hash TEXT NOT NULL,
        scores_json TEXT NOT NULL,
        decision TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_gl_session ON gate_logs(session_id, created_at);

      CREATE TABLE IF NOT EXISTS arbitration_queue (
        id TEXT PRIMARY KEY,
        src_node_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
        dst_node_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
        reason TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('open','resolved','dismissed')),
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_aq_status ON arbitration_queue(status, created_at);

      CREATE TABLE IF NOT EXISTS session_state (
        session_id TEXT PRIMARY KEY,
        last_dreamed_turn_ref TEXT,
        pending_turns INTEGER NOT NULL DEFAULT 0,
        last_activity_at INTEGER NOT NULL,
        init_mount_state TEXT NOT NULL CHECK(init_mount_state IN ('unmounted','mounted','exhausted')) DEFAULT 'unmounted',
        empty_mount_attempts INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS pending_dream_turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn_ref TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pdt_session ON pending_dream_turns(session_id, created_at);
    `,
  },
];

export function rowToNode(row: Record<string, unknown>): KnowledgeNodeRecord {
  return {
    id: String(row.id),
    kind: row.kind as KnowledgeKind,
    state: row.state as KnowledgeState,
    title: String(row.title),
    summary: String(row.summary),
    blobId: String(row.blob_id),
    embedding: decodeVector(row.embedding as Uint8Array),
    hitCount: Number(row.hit_count),
    validFrom: Number(row.valid_from),
    validTo: row.valid_to === null || row.valid_to === undefined ? null : Number(row.valid_to),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    sourceTrigger: row.source_trigger as TriggerSource,
  };
}

export function rowToRawFact(row: Record<string, unknown>): RawFactRecord {
  return {
    id: String(row.id),
    blobId: String(row.blob_id),
    sessionId: String(row.session_id),
    turnRef: String(row.turn_ref),
    rawFactType: row.raw_fact_type as RawFactType,
    contentHash: String(row.content_hash),
    coolingState: row.cooling_state as CoolingState,
    createdAt: Number(row.created_at),
    coolAfter: Number(row.cool_after),
  };
}

export function rowToEdge(row: Record<string, unknown>): KnowledgeEdgeRecord {
  return {
    id: String(row.id),
    srcId: String(row.src_id),
    dstId: String(row.dst_id),
    edgeType: row.edge_type as KnowledgeEdgeType,
    dstKind: row.dst_kind as EdgeDestinationKind,
    createdAt: Number(row.created_at),
    metadataJson: String(row.metadata_json),
  };
}
