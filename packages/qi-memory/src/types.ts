// P-0001, D-0001, F-0002
import type { Clock, EmbeddingProvider } from "@qi/local-ai";

export type ExcerptRole = "user" | "assistant" | "tool";
export type MemoryItemState = "active" | "deleted";
export type MemoryOpAction = "ADD" | "UPDATE" | "DELETE" | "NOOP";

export interface RawExcerptInput {
  readonly turnIndex: number;
  readonly role: ExcerptRole;
  readonly content: string;
  readonly isToolOutput?: boolean;
  readonly entryId?: string;
}

export interface StoredRawExcerpt {
  readonly excerptId: string;
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly role: ExcerptRole;
  readonly content: string;
  readonly contentHash: string;
  readonly tokenEst: number;
  readonly isToolOutput: boolean;
  readonly entryId: string | null;
  readonly createdAt: number;
}

export interface MemoryItemRecord {
  readonly itemId: string;
  readonly sessionId: string;
  readonly summary: string;
  readonly embedding: Float32Array;
  readonly state: MemoryItemState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastTurnIndex: number;
}

export interface MemoryConsolidationProposal {
  readonly action: MemoryOpAction;
  readonly targetItemId?: string;
  readonly summary?: string;
  readonly sourceExcerptIds?: readonly string[];
}

export interface MemoryConsolidatorInput {
  readonly sessionId: string;
  readonly incomingExcerpts: readonly StoredRawExcerpt[];
  readonly existingCandidates: readonly {
    readonly itemId: string;
    readonly summary: string;
    readonly lastTurnIndex: number;
    readonly similarity: number;
  }[];
}

export interface MemoryConsolidator {
  consolidate(input: MemoryConsolidatorInput): Promise<unknown>;
}

export interface MemoryRecallOptions {
  readonly topK?: number;
  readonly maxInjectionTokens?: number;
  readonly maxToolExcerptChars?: number;
  readonly activeWindowMinTurn?: number;
  readonly thresholdOverride?: number;
}

export interface ExpandedExcerpt {
  readonly excerptId: string;
  readonly turnIndex: number;
  readonly role: ExcerptRole;
  readonly content: string;
  readonly truncated: boolean;
  readonly tokenEst: number;
}

export interface RecalledMemoryEntry {
  readonly itemId: string;
  readonly summary: string;
  readonly score: number;
  readonly lastTurnIndex: number;
  readonly excerpts: readonly ExpandedExcerpt[];
}

export interface MemoryRecallResult {
  readonly sessionId: string;
  readonly entries: readonly RecalledMemoryEntry[];
  readonly markdown: string;
  readonly totalTokens: number;
  readonly latencyMs: number;
  readonly cosineMs: number;
  readonly skippedLiveWindowExcerpts: number;
}

export interface IngestResult {
  readonly sessionId: string;
  readonly storedExcerptIds: readonly string[];
  readonly appliedOps: readonly {
    readonly action: MemoryOpAction | "REJECTED_MALFORMED";
    readonly itemId?: string;
    readonly reason?: string;
  }[];
}

export interface QiMemoryServiceOptions {
  readonly dbPath: string;
  readonly embedder: EmbeddingProvider;
  readonly consolidator: MemoryConsolidator;
  readonly clock?: Clock;
  readonly defaultThreshold?: number;
  readonly calibrationVersion?: string;
  readonly defaultTopK?: number;
  readonly defaultMaxInjectionTokens?: number;
  readonly defaultMaxToolExcerptChars?: number;
  readonly consolidatorCandidateTopK?: number;
  readonly allowVectorSpaceMismatch?: boolean;
}
