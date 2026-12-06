// P-0001, D-0001, F-0003
export type RawFactType = "dialogue_turn" | "user_correction" | "tool_evidence";
export type CoolingState = "hot" | "warm" | "cold";
export type KnowledgeKind = "fact" | "experience";
export type KnowledgeState = "draft" | "validated" | "superseded" | "stale" | "collapsed";
export type KnowledgeEdgeType =
  | "DERIVED_FROM"
  | "SUPERSEDES"
  | "CONFLICTS_WITH"
  | "REFINES"
  | "COMPLEMENTS";
export type EdgeDestinationKind = "raw_fact" | "knowledge";
export type HookRole = "produced" | "recalled";
export type TriggerSource = "dreaming" | "explicit_user_correction" | "human_approval";
export type Gate1Decision = "DROP" | "PASS_OBSERVE" | "PASS_DIRECT";
export type ReviewRelationType =
  | "DUPLICATE"
  | "SUPERSEDES"
  | "CONFLICTS_WITH"
  | "REFINES"
  | "COMPLEMENTS"
  | "NONE";
export type InitMountState = "unmounted" | "mounted" | "exhausted";
export type ArbitrationStatus = "open" | "resolved" | "dismissed";
export type ReadRecipe = "STANDARD_QA" | "AUDIT_WITH_FACTS" | "HISTORY_EVOLUTION";

export interface ContentBlob {
  readonly blobId: string;
  readonly content: string;
  readonly contentHash: string;
  readonly charLen: number;
  readonly createdAt: number;
}

export interface RawFactRecord {
  readonly id: string;
  readonly blobId: string;
  readonly sessionId: string;
  readonly turnRef: string;
  readonly rawFactType: RawFactType;
  readonly contentHash: string;
  readonly coolingState: CoolingState;
  readonly createdAt: number;
  readonly coolAfter: number;
}

export interface KnowledgeNodeRecord {
  readonly id: string;
  readonly kind: KnowledgeKind;
  readonly state: KnowledgeState;
  readonly title: string;
  readonly summary: string;
  readonly blobId: string;
  readonly embedding: Float32Array;
  readonly hitCount: number;
  readonly validFrom: number;
  readonly validTo: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly sourceTrigger: TriggerSource;
}

export interface KnowledgeEdgeRecord {
  readonly id: string;
  readonly srcId: string;
  readonly dstId: string;
  readonly edgeType: KnowledgeEdgeType;
  readonly dstKind: EdgeDestinationKind;
  readonly createdAt: number;
  readonly metadataJson: string;
}

export interface NodeHookRecord {
  readonly nodeId: string;
  readonly hookId: string;
  readonly role: HookRole;
  readonly createdAt: number;
}

export interface GateLogRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly stage: string;
  readonly inputHash: string;
  readonly scoresJson: string;
  readonly decision: string;
  readonly reason: string;
  readonly createdAt: number;
}

export interface ArbitrationRecord {
  readonly id: string;
  readonly srcNodeId: string;
  readonly dstNodeId: string;
  readonly reason: string;
  readonly status: ArbitrationStatus;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
}

export interface SessionStateRecord {
  readonly sessionId: string;
  readonly lastDreamedTurnRef: string | null;
  readonly pendingTurns: number;
  readonly lastActivityAt: number;
  readonly initMountState: InitMountState;
  readonly emptyMountAttempts: number;
}

export interface DialogueTurnInput {
  readonly sessionId: string;
  readonly turnRef: string;
  readonly userText: string;
  readonly assistantText: string;
  readonly toolSummary?: string;
  readonly rawFactType?: RawFactType;
  readonly timestamp?: number;
}

export interface ExtractedKnowledgeCandidate {
  readonly kind: KnowledgeKind;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly validFrom?: number;
}

export interface KnowledgeExtractor {
  extract(input: {
    readonly rawText: string;
    readonly sourceTrigger: TriggerSource;
    readonly sessionId: string;
  }): Promise<readonly ExtractedKnowledgeCandidate[]>;
}

export interface ReviewCandidateNode {
  readonly id: string;
  readonly kind: KnowledgeKind;
  readonly state: KnowledgeState;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly validFrom: number;
  readonly similarity: number;
}

export interface ProposedEdge {
  readonly relation: ReviewRelationType;
  readonly targetNodeId?: string;
  readonly reason?: string;
}

export interface KnowledgeReviewResult {
  readonly generalizedTitle?: string;
  readonly generalizedSummary?: string;
  readonly generalizedBody?: string;
  readonly validFrom?: number;
  readonly relations: readonly ProposedEdge[];
}

export interface KnowledgeReviewer {
  review(input: {
    readonly candidate: {
      readonly id: string;
      readonly kind: KnowledgeKind;
      readonly title: string;
      readonly summary: string;
      readonly body: string;
      readonly validFrom: number;
      readonly sourceTrigger: TriggerSource;
    };
    readonly existingCandidates: readonly ReviewCandidateNode[];
  }): Promise<KnowledgeReviewResult>;
}

export interface Gate1Scores {
  readonly taskRelevance: number;
  readonly novelty: number;
  readonly reusability: number;
  readonly storageValue: number;
  readonly verifiedResolution: number;
}

export interface PrecipitationResult {
  readonly sessionId: string;
  readonly trigger: TriggerSource;
  readonly gate1Decision: Gate1Decision;
  readonly rawFactId: string | null;
  readonly createdNodeIds: readonly string[];
  readonly duplicateNodeIds: readonly string[];
  readonly promotedNodeIds: readonly string[];
  readonly blockedFactMutations: readonly string[];
  readonly arbitrationIds: readonly string[];
  readonly rejectedEdges: number;
}

export interface MountSubgraphResult {
  readonly sessionId: string;
  readonly performed: boolean;
  readonly attachedNodeIds: readonly string[];
  readonly initMountState: InitMountState;
  readonly emptyMountAttempts: number;
}

export interface ConflictAlertItem {
  readonly edgeId: string;
  readonly primaryNodeId: string;
  readonly conflictingNodeId: string;
  readonly conflictingKind: KnowledgeKind;
  readonly conflictingState: KnowledgeState;
  readonly conflictingTitle: string;
  readonly conflictingSummary: string;
}

export interface KnowledgeReadResult {
  readonly sessionId: string;
  readonly markdown: string;
  readonly matchedNodeIds: readonly string[];
  readonly fullBodyNodeIds: readonly string[];
  readonly neighborNodeIds: readonly string[];
  readonly conflictAlerts: readonly ConflictAlertItem[];
  readonly scannedCount: number;
  readonly cosineMs: number;
  readonly totalMs: number;
}

export interface RollbackResult {
  readonly sessionId: string;
  readonly removedHooks: number;
  readonly collapsedNodeIds: readonly string[];
  readonly preservedNodeIds: readonly string[];
}

export interface LeafContentResult {
  readonly found: boolean;
  readonly uuid: string;
  readonly sourceKind?: "knowledge" | "raw_fact";
  readonly title?: string;
  readonly content?: string;
  readonly error?: string;
}

export interface KnowledgeStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string, nowMs: number): void;
  runInTransaction<T>(fn: () => T): T;
  integrityCheck(): boolean;
  close(): void;
  putContentBlob(content: string, nowMs: number): ContentBlob;
  getContentBlob(blobId: string): ContentBlob | null;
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
  }): RawFactRecord;
  findRawFactByKey(sessionId: string, turnRef: string, contentHash: string): RawFactRecord | null;
  getRawFact(id: string): RawFactRecord | null;
  coolRawFacts(nowMs: number): { readonly toWarm: number; readonly toCold: number };
  insertKnowledgeNode(node: KnowledgeNodeRecord): void;
  getKnowledgeNode(id: string): KnowledgeNodeRecord | null;
  updateKnowledgeNodeContent(input: {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly blobId: string;
    readonly embedding: Float32Array;
    readonly validFrom?: number;
    readonly updatedAt: number;
  }): void;
  transitionNodeState(
    id: string,
    toState: KnowledgeState,
    nowMs: number,
    validTo?: number | null,
  ): void;
  incrementHitCount(ids: readonly string[], nowMs: number): void;
  listNodesByStates(states: readonly KnowledgeState[]): KnowledgeNodeRecord[];
  getSubgraphNodes(hookId: string, states: readonly KnowledgeState[]): KnowledgeNodeRecord[];
  countSubgraphNodes(hookId: string, states: readonly KnowledgeState[]): number;
  insertEdge(edge: KnowledgeEdgeRecord): void;
  listEdgesForNodes(
    nodeIds: readonly string[],
    edgeTypes?: readonly KnowledgeEdgeType[],
  ): KnowledgeEdgeRecord[];
  addNodeHook(nodeId: string, hookId: string, role: HookRole, nowMs: number): boolean;
  listNodeHooks(nodeId: string): NodeHookRecord[];
  countIndependentProducedSessions(nodeId: string): number;
  rollbackProducedHooks(hookId: string, nowMs: number): RollbackResult;
  insertGateLog(log: GateLogRecord): void;
  listGateLogs(sessionId?: string): GateLogRecord[];
  enqueueArbitration(record: ArbitrationRecord): void;
  listArbitrationQueue(status?: ArbitrationStatus): ArbitrationRecord[];
  resolveArbitration(id: string, status: "resolved" | "dismissed", nowMs: number): boolean;
  getSessionState(sessionId: string): SessionStateRecord | null;
  upsertSessionState(state: SessionStateRecord): void;
  listActiveSessionIds(sinceMs: number): string[];
  updateNodeEmbedding(id: string, embedding: Float32Array, nowMs: number): void;
  listAllNodes(): KnowledgeNodeRecord[];
  isLeafAccessibleToSession(uuid: string, sessionId: string): boolean;
  enqueuePendingDreamTurn(sessionId: string, turn: DialogueTurnInput, nowMs: number): void;
  dequeuePendingDreamTurns(sessionId: string): DialogueTurnInput[];
  countPendingDreamTurns(sessionId: string): number;
  listSessionsWithPendingDreamTurns(): string[];
}
