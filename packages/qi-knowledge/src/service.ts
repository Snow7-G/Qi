// P-0001, D-0001, F-0003
import {
  DEFAULT_BILINGUAL_CALIBRATION_PAIRS,
  calibrateThreshold,
  systemClock,
  type CalibrationPair,
  type CalibrationReport,
  type Clock,
  type DecisionEngine,
  type EmbeddingProvider,
} from "@qi/local-ai";
import { HeuristicKnowledgeExtractor, HeuristicKnowledgeReviewer } from "./models.js";
import { KnowledgeReadPath, type RetrieveOptions } from "./read-path.js";
import { SqliteKnowledgeStore } from "./store.js";
import { RsiTriggerPolicy } from "./triggers.js";
import type {
  ArbitrationRecord,
  ArbitrationStatus,
  DialogueTurnInput,
  KnowledgeExtractor,
  KnowledgeNodeRecord,
  KnowledgeReadResult,
  KnowledgeReviewer,
  KnowledgeStore,
  LeafContentResult,
  MountSubgraphResult,
  PrecipitationResult,
  RollbackResult,
  TriggerSource,
} from "./types.js";
import { KnowledgeWritePath } from "./write-path.js";

export interface QiKnowledgeServiceOptions {
  readonly dbPath?: string;
  readonly store?: KnowledgeStore;
  readonly embedder: EmbeddingProvider;
  readonly decisionEngine: DecisionEngine;
  readonly extractor?: KnowledgeExtractor;
  readonly reviewer?: KnowledgeReviewer;
  readonly clock?: Clock;
  readonly dreamEveryNTurns?: number;
  readonly idleTimeoutMs?: number;
  readonly calibratedThreshold?: number;
  readonly calibrationCorpus?: readonly CalibrationPair[];
}

export class QiKnowledgeService {
  readonly store: KnowledgeStore;
  private readonly embedder: EmbeddingProvider;
  private readonly clock: Clock;
  private readonly writePath: KnowledgeWritePath;
  private readonly readPath: KnowledgeReadPath;
  private readonly triggerPolicy: RsiTriggerPolicy;
  private readonly calibrationCorpus: readonly CalibrationPair[];
  private threshold: number;
  private vectorSpaceReady = false;
  private lastPrecipitationResults: PrecipitationResult[] = [];

  constructor(options: QiKnowledgeServiceOptions) {
    this.store = options.store ?? new SqliteKnowledgeStore(options.dbPath ?? ":memory:");
    this.embedder = options.embedder;
    this.clock = options.clock ?? systemClock;
    this.calibrationCorpus = options.calibrationCorpus ?? DEFAULT_BILINGUAL_CALIBRATION_PAIRS;
    const savedThreshold = this.store.getMeta("calibrated_threshold");
    if (options.calibratedThreshold !== undefined) {
      this.threshold = options.calibratedThreshold;
      this.store.setMeta("calibrated_threshold", String(options.calibratedThreshold), this.clock.now());
    } else {
      this.threshold = savedThreshold !== null ? Number(savedThreshold) : 0.65;
    }

    this.writePath = new KnowledgeWritePath({
      store: this.store,
      embedder: this.embedder,
      decisionEngine: options.decisionEngine,
      extractor: options.extractor ?? new HeuristicKnowledgeExtractor(),
      reviewer: options.reviewer ?? new HeuristicKnowledgeReviewer(),
      clock: this.clock,
      ensureVectorSpaceLocked: () => this.ensureVectorSpaceLocked(),
    });

    this.readPath = new KnowledgeReadPath({
      store: this.store,
      embedder: this.embedder,
      clock: this.clock,
      getThreshold: () => this.threshold,
      ensureVectorSpaceLocked: () => this.ensureVectorSpaceLocked(),
    });

    this.triggerPolicy = new RsiTriggerPolicy({
      dreamEveryNTurns: options.dreamEveryNTurns,
      idleTimeoutMs: options.idleTimeoutMs,
      clock: this.clock,
      store: this.store,
      decisionEngine: options.decisionEngine,
      onDreamFlush: async (_sessionId, turns) => {
        for (const turn of turns) {
          const result = await this.writePath.precipitateTurn(turn, "dreaming");
          this.lastPrecipitationResults.push(result);
        }
      },
      onImmediateCorrection: async (turn) => {
        const result = await this.writePath.precipitateTurn(turn, "explicit_user_correction");
        this.lastPrecipitationResults.push(result);
      },
    });
  }

  async ensureVectorSpaceLocked(): Promise<void> {
    if (this.vectorSpaceReady) return;
    const now = this.clock.now();
    const savedModel = this.store.getMeta("embedding_model_id");
    const savedDim = this.store.getMeta("embedding_dim");
    if (savedModel === null || savedDim === null) {
      this.store.setMeta("embedding_model_id", this.embedder.modelId, now);
      this.store.setMeta("embedding_dim", String(this.embedder.dim), now);
    } else if (savedModel !== this.embedder.modelId || Number(savedDim) !== this.embedder.dim) {
      await this.reindexAllEmbeddings();
    }
    if (this.store.getMeta("calibrated_threshold") === null) {
      await this.recalibrateThreshold();
    } else {
      this.threshold = Number(this.store.getMeta("calibrated_threshold"));
    }
    this.vectorSpaceReady = true;
  }

  async recalibrateThreshold(): Promise<CalibrationReport> {
    const result = await calibrateThreshold(this.embedder, this.calibrationCorpus);
    this.threshold = result.recommendedThreshold;
    this.store.setMeta("calibrated_threshold", String(result.recommendedThreshold), this.clock.now());
    return result;
  }

  async reindexAllEmbeddings(): Promise<number> {
    const now = this.clock.now();
    const nodes = this.store.listAllNodes();
    const recomputed: { readonly id: string; readonly vec: Float32Array }[] = [];
    for (const node of nodes) {
      const body = this.store.getContentBlob(node.blobId)?.content ?? "";
      const vec = await this.embedder.embedPassage(`${node.title}\n${node.summary}\n${body}`);
      recomputed.push({ id: node.id, vec });
    }
    const cal = await calibrateThreshold(this.embedder, this.calibrationCorpus);
    this.store.runInTransaction(() => {
      for (const item of recomputed) {
        this.store.updateNodeEmbedding(item.id, item.vec, now);
      }
      this.store.setMeta("embedding_model_id", this.embedder.modelId, now);
      this.store.setMeta("embedding_dim", String(this.embedder.dim), now);
      this.store.setMeta("calibrated_threshold", String(cal.recommendedThreshold), now);
    });
    this.threshold = cal.recommendedThreshold;
    return nodes.length;
  }

  async onTurnSettled(turn: DialogueTurnInput): Promise<{
    readonly immediateTriggered: boolean;
    readonly dreamTriggered: boolean;
  }> {
    return this.triggerPolicy.onTurnSettled(turn);
  }

  async flushDreaming(sessionId: string): Promise<void> {
    await this.triggerPolicy.flushDreaming(sessionId);
  }

  async flushAllDreaming(): Promise<void> {
    await this.triggerPolicy.flushAll();
  }

  precipitateDirect(turn: DialogueTurnInput, trigger: TriggerSource): Promise<PrecipitationResult> {
    return this.writePath.precipitateTurn(turn, trigger);
  }

  mountSessionSubgraph(
    sessionId: string,
    query: string,
    maxMount?: number,
  ): Promise<MountSubgraphResult> {
    return this.readPath.mountSessionSubgraph(sessionId, query, maxMount);
  }

  retrieveFromSubgraph(
    sessionId: string,
    query: string,
    options?: RetrieveOptions,
  ): Promise<KnowledgeReadResult> {
    return this.readPath.retrieveFromSubgraph(sessionId, query, options);
  }

  getLeafContent(uuid: string, sessionId?: string): LeafContentResult {
    const cleanId = uuid.trim();
    if (!cleanId) {
      return { found: false, uuid: cleanId, error: "UUID must be non-empty." };
    }
    if (sessionId !== undefined && !this.store.isLeafAccessibleToSession(cleanId, sessionId)) {
      return {
        found: false,
        uuid: cleanId,
        error: `UUID ${cleanId} is not accessible in session ${sessionId} subgraph.`,
      };
    }
    const node = this.store.getKnowledgeNode(cleanId);
    if (node) {
      const blob = this.store.getContentBlob(node.blobId);
      if (!blob) {
        return { found: false, uuid: cleanId, error: `Content blob missing for knowledge node ${cleanId}` };
      }
      return {
        found: true,
        uuid: cleanId,
        sourceKind: "knowledge",
        title: node.title,
        content: blob.content,
      };
    }
    const rawFact = this.store.getRawFact(cleanId);
    if (rawFact) {
      const blob = this.store.getContentBlob(rawFact.blobId);
      if (!blob) {
        return { found: false, uuid: cleanId, error: `Content blob missing for raw_fact ${cleanId}` };
      }
      return {
        found: true,
        uuid: cleanId,
        sourceKind: "raw_fact",
        title: `raw_fact:${rawFact.sessionId}/${rawFact.turnRef}`,
        content: blob.content,
      };
    }
    return { found: false, uuid: cleanId, error: `No knowledge node or raw_fact found for UUID: ${cleanId}` };
  }

  rollbackSession(sessionId: string): RollbackResult {
    return this.store.rollbackProducedHooks(`session:${sessionId}`, this.clock.now());
  }

  markStaleNodes(staleTtlMs: number): string[] {
    const now = this.clock.now();
    const validated = this.store.listNodesByStates(["validated"]);
    const transitioned: string[] = [];
    for (const node of validated) {
      const expiredByValidTo = node.validTo !== null && node.validTo <= now;
      const expiredByTtl = now - node.updatedAt >= staleTtlMs;
      if (expiredByValidTo || expiredByTtl) {
        this.store.transitionNodeState(node.id, "stale", now);
        transitioned.push(node.id);
      }
    }
    return transitioned;
  }

  coolRawFacts(): { readonly toWarm: number; readonly toCold: number } {
    return this.store.coolRawFacts(this.clock.now());
  }

  listArbitrationQueue(status?: ArbitrationStatus): ArbitrationRecord[] {
    return this.store.listArbitrationQueue(status);
  }

  resolveArbitration(id: string, status: "resolved" | "dismissed"): boolean {
    return this.store.resolveArbitration(id, status, this.clock.now());
  }

  listValidatedNodes(): KnowledgeNodeRecord[] {
    return this.store.listNodesByStates(["validated"]);
  }

  drainRecentPrecipitationResults(): PrecipitationResult[] {
    const copy = [...this.lastPrecipitationResults];
    this.lastPrecipitationResults = [];
    return copy;
  }

  getPendingDreamTurns(sessionId: string): number {
    return this.triggerPolicy.getPendingCount(sessionId);
  }

  getGlobalScanCount(): number {
    return this.readPath.getGlobalScanCount();
  }

  resetGlobalScanCount(): void {
    this.readPath.resetGlobalScanCount();
  }

  getThreshold(): number {
    return this.threshold;
  }

  async close(): Promise<void> {
    this.triggerPolicy.dispose();
    await this.triggerPolicy.flushAll();
    this.store.close();
  }
}
