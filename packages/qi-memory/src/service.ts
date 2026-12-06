// P-0001, D-0001, F-0002
import { performance } from "node:perf_hooks";
import {
  estimateTokens,
  isPlainRecord,
  normalizeVector,
  systemClock,
  topKCosine,
  truncateWithMarker,
  type Clock,
  type EmbeddingProvider,
  type VectorSpaceMeta,
} from "@qi/local-ai";
import { SqliteMemoryStore, type MemoryStore } from "./store.js";
import type {
  ExpandedExcerpt,
  IngestResult,
  MemoryConsolidator,
  MemoryConsolidationProposal,
  MemoryItemRecord,
  MemoryOpAction,
  MemoryRecallOptions,
  MemoryRecallResult,
  QiMemoryServiceOptions,
  RawExcerptInput,
  RecalledMemoryEntry,
  StoredRawExcerpt,
} from "./types.js";

const VALID_ACTIONS = new Set<MemoryOpAction>(["ADD", "UPDATE", "DELETE", "NOOP"]);

function parseProposals(raw: unknown): { ok: true; ops: MemoryConsolidationProposal[] } | { ok: false; reason: string } {
  const arr = Array.isArray(raw) ? raw : isPlainRecord(raw) && Array.isArray(raw.operations) ? raw.operations : null;
  if (!arr) return { ok: false, reason: "consolidator output is not an operations array" };
  const ops: MemoryConsolidationProposal[] = [];
  for (const entry of arr) {
    if (!isPlainRecord(entry) || typeof entry.action !== "string" || !VALID_ACTIONS.has(entry.action as MemoryOpAction)) {
      return { ok: false, reason: `invalid consolidation action: ${JSON.stringify(entry)}` };
    }
    const action = entry.action as MemoryOpAction;
    const targetItemId = typeof entry.targetItemId === "string" && entry.targetItemId.trim() ? entry.targetItemId.trim() : undefined;
    const summary = typeof entry.summary === "string" && entry.summary.trim() ? entry.summary.trim() : undefined;
    const sourceExcerptIds = Array.isArray(entry.sourceExcerptIds)
      ? entry.sourceExcerptIds.filter((s): s is string => typeof s === "string" && s.length > 0)
      : undefined;
    if ((action === "ADD" || action === "UPDATE") && !summary) {
      return { ok: false, reason: `${action} missing non-empty summary` };
    }
    if ((action === "UPDATE" || action === "DELETE") && !targetItemId) {
      return { ok: false, reason: `${action} missing targetItemId` };
    }
    ops.push({ action, targetItemId, summary, sourceExcerptIds });
  }
  return { ok: true, ops };
}

export class QiMemoryService {
  private readonly store: MemoryStore;
  private embedder: EmbeddingProvider;
  private readonly consolidator: MemoryConsolidator;
  private readonly clock: Clock;
  private readonly defaultTopK: number;
  private readonly defaultMaxInjectionTokens: number;
  private readonly defaultMaxToolExcerptChars: number;
  private readonly consolidatorCandidateTopK: number;
  private readonly sessionQueues = new Map<string, Promise<unknown>>();
  private readonly sessionCache = new Map<string, MemoryItemRecord[]>();
  private reindexBarrier: Promise<void> = Promise.resolve();
  private vectorMeta: VectorSpaceMeta;

  constructor(options: QiMemoryServiceOptions) {
    this.clock = options.clock ?? systemClock;
    this.embedder = options.embedder;
    this.consolidator = options.consolidator;
    this.defaultTopK = options.defaultTopK ?? 3;
    this.defaultMaxInjectionTokens = options.defaultMaxInjectionTokens ?? 3500;
    this.defaultMaxToolExcerptChars = options.defaultMaxToolExcerptChars ?? 1600;
    this.consolidatorCandidateTopK = options.consolidatorCandidateTopK ?? 10;
    this.store = new SqliteMemoryStore(options.dbPath, this.clock.now());
    try {
      this.vectorMeta = this.store.verifyVectorSpace(this.embedder, {
        threshold: options.defaultThreshold ?? 0.6,
        calibrationVersion: options.calibrationVersion ?? "default-v1",
        nowMs: this.clock.now(),
      });
    } catch (error) {
      if (options.allowVectorSpaceMismatch) {
        this.vectorMeta = this.store.getVectorMeta() ?? {
          modelId: this.embedder.modelId,
          dim: this.embedder.dim,
          threshold: options.defaultThreshold ?? 0.6,
          calibrationVersion: options.calibrationVersion ?? "mismatch-pending",
          calibratedAt: this.clock.now(),
        };
      } else {
        this.store.close();
        throw error;
      }
    }
  }

  getVectorMeta(): VectorSpaceMeta {
    return this.vectorMeta;
  }

  async reindex(
    provider: EmbeddingProvider,
    threshold: number,
    calibrationVersion: string,
  ): Promise<{ readonly reindexedCount: number; readonly meta: VectorSpaceMeta }> {
    let release!: () => void;
    const prevBarrier = this.reindexBarrier;
    const nextBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.reindexBarrier = prevBarrier.then(() => nextBarrier);
    await prevBarrier;
    try {
      await this.flushAll();
      const result = await this.store.reindexAll(provider, threshold, calibrationVersion, this.clock.now());
      this.embedder = provider;
      this.vectorMeta = result.meta;
      this.sessionCache.clear();
      return result;
    } finally {
      release();
    }
  }

  ingestTurns(sessionId: string, excerpts: readonly RawExcerptInput[]): Promise<IngestResult> {
    return this.enqueueSession(sessionId, () => this.ingestTurnsSerialized(sessionId, excerpts));
  }

  async recall(sessionId: string, query: string, options: MemoryRecallOptions = {}): Promise<MemoryRecallResult> {
    const started = performance.now();
    this.store.verifyVectorSpace(this.embedder);
    const activeItems = this.getCachedActiveItems(sessionId);
    if (activeItems.length === 0 || !query.trim()) {
      return {
        sessionId,
        entries: [],
        markdown: "",
        totalTokens: 0,
        latencyMs: performance.now() - started,
        cosineMs: 0,
        skippedLiveWindowExcerpts: 0,
      };
    }

    const queryVec = normalizeVector(await this.embedder.embedQuery(query));
    const threshold = options.thresholdOverride ?? this.vectorMeta.threshold;
    const topK = Math.max(1, options.topK ?? this.defaultTopK);
    const maxTokens = Math.max(0, options.maxInjectionTokens ?? this.defaultMaxInjectionTokens);
    const maxToolChars = Math.max(120, options.maxToolExcerptChars ?? this.defaultMaxToolExcerptChars);
    const liveMinTurn = options.activeWindowMinTurn;

    const cosineStart = performance.now();
    const scored = topKCosine(
      queryVec,
      activeItems.map((item) => ({ item, vector: item.embedding })),
      { topK: topK * 2, minScore: threshold },
    );
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.item.lastTurnIndex - a.item.lastTurnIndex));
    const topMatched = scored.slice(0, topK);
    const cosineMs = performance.now() - cosineStart;

    if (topMatched.length === 0) {
      return {
        sessionId,
        entries: [],
        markdown: "",
        totalTokens: 0,
        latencyMs: performance.now() - started,
        cosineMs,
        skippedLiveWindowExcerpts: 0,
      };
    }

    const header = "## Session Memory Recall\n";
    let usedTokens = estimateTokens(header);
    const entries: RecalledMemoryEntry[] = [];
    const blocks: string[] = [header];
    let skippedLiveWindowExcerpts = 0;

    for (const match of topMatched) {
      const itemHeader = `\n### ${match.item.summary} (score=${match.score.toFixed(3)}, turn=${match.item.lastTurnIndex})\n`;
      const headerTokens = estimateTokens(itemHeader);
      if (usedTokens + headerTokens > maxTokens) break;
      usedTokens += headerTokens;

      const linked = this.store.getLinkedExcerpts(sessionId, match.item.itemId);
      const dialogueExcerpts: StoredRawExcerpt[] = [];
      const toolExcerpts: StoredRawExcerpt[] = [];
      for (const ex of linked) {
        if (liveMinTurn !== undefined && ex.turnIndex >= liveMinTurn) {
          skippedLiveWindowExcerpts += 1;
          continue;
        }
        if (ex.isToolOutput) toolExcerpts.push(ex);
        else dialogueExcerpts.push(ex);
      }

      const ordered = [...dialogueExcerpts, ...toolExcerpts];
      const expanded: ExpandedExcerpt[] = [];
      const lines: string[] = [itemHeader];

      for (const ex of ordered) {
        const remainingTokens = maxTokens - usedTokens;
        if (remainingTokens <= 24) break;
        const rawText = ex.isToolOutput && ex.content.length > maxToolChars
          ? truncateWithMarker(ex.content, maxToolChars, ex.excerptId)
          : ex.content;
        let finalText = rawText;
        let truncated = rawText.length < ex.content.length;
        let line = `- [turn ${ex.turnIndex} | ${ex.role}]: ${finalText}\n`;
        let lineTokens = estimateTokens(line);
        if (lineTokens > remainingTokens) {
          const budgetChars = Math.max(40, Math.floor((remainingTokens - 16) * 2.5));
          finalText = truncateWithMarker(rawText, budgetChars, ex.excerptId);
          truncated = true;
          line = `- [turn ${ex.turnIndex} | ${ex.role}]: ${finalText}\n`;
          lineTokens = estimateTokens(line);
          if (lineTokens > remainingTokens) break;
        }
        usedTokens += lineTokens;
        lines.push(line);
        expanded.push({
          excerptId: ex.excerptId,
          turnIndex: ex.turnIndex,
          role: ex.role,
          content: finalText,
          truncated,
          tokenEst: lineTokens,
        });
      }

      entries.push({
        itemId: match.item.itemId,
        summary: match.item.summary,
        score: match.score,
        lastTurnIndex: match.item.lastTurnIndex,
        excerpts: expanded,
      });
      blocks.push(lines.join(""));
    }

    let markdown = entries.length > 0 ? blocks.join("").trim() : "";
    let finalTokens = markdown ? estimateTokens(markdown) : 0;
    if (finalTokens > maxTokens) {
      if (maxTokens <= 0) {
        markdown = "";
        finalTokens = 0;
      } else {
        markdown = truncateWithMarker(markdown, Math.max(1, Math.floor(maxTokens * 1.2)));
        while (markdown.length > 0 && estimateTokens(markdown) > maxTokens) {
          markdown = markdown.slice(0, Math.max(0, markdown.length - 4));
        }
        finalTokens = markdown ? estimateTokens(markdown) : 0;
      }
    }
    return {
      sessionId,
      entries: markdown ? entries : [],
      markdown,
      totalTokens: finalTokens,
      latencyMs: performance.now() - started,
      cosineMs,
      skippedLiveWindowExcerpts,
    };
  }

  buildCompactionSummary(sessionId: string): string {
    const items = this.getCachedActiveItems(sessionId);
    if (items.length === 0) return "";
    const sorted = [...items].sort((a, b) => a.lastTurnIndex - b.lastTurnIndex);
    const lines = ["## Compacted Session Memory Ledger"];
    for (const item of sorted) {
      lines.push(`- [turn ${item.lastTurnIndex}] ${item.summary}`);
    }
    return lines.join("\n");
  }

  getActiveItems(sessionId: string): readonly MemoryItemRecord[] {
    return this.getCachedActiveItems(sessionId);
  }

  getLinkedExcerpts(sessionId: string, itemId: string): readonly StoredRawExcerpt[] {
    return this.store.getLinkedExcerpts(sessionId, itemId);
  }

  getOpsLog(sessionId: string) {
    return this.store.getOpsLog(sessionId);
  }

  clearSession(sessionId: string): Promise<void> {
    return this.enqueueSession(sessionId, async () => {
      this.store.clearSession(sessionId);
      this.sessionCache.delete(sessionId);
    });
  }

  async flushAll(): Promise<void> {
    await Promise.allSettled([...this.sessionQueues.values()]);
  }

  integrityCheck(): boolean {
    return this.store.integrityCheck();
  }

  async close(): Promise<void> {
    await this.flushAll();
    this.sessionCache.clear();
    this.store.close();
  }

  private async ingestTurnsSerialized(sessionId: string, excerpts: readonly RawExcerptInput[]): Promise<IngestResult> {
    this.store.verifyVectorSpace(this.embedder);
    const nowMs = this.clock.now();
    const stored = this.store.insertRawExcerpts(sessionId, excerpts, nowMs);
    if (stored.length === 0) {
      return { sessionId, storedExcerptIds: [], appliedOps: [] };
    }

    const combinedText = stored.map((e) => `${e.role}: ${e.content}`).join("\n").slice(0, 4000);
    const probeVec = normalizeVector(await this.embedder.embedQuery(combinedText));
    const existingItems = this.getCachedActiveItems(sessionId);
    const candidates = topKCosine(
      probeVec,
      existingItems.map((item) => ({ item, vector: item.embedding })),
      { topK: this.consolidatorCandidateTopK },
    ).map((c) => ({
      itemId: c.item.itemId,
      summary: c.item.summary,
      lastTurnIndex: c.item.lastTurnIndex,
      similarity: c.score,
    }));

    let rawOps: unknown;
    try {
      rawOps = await this.consolidator.consolidate({
        sessionId,
        incomingExcerpts: stored,
        existingCandidates: candidates,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.store.logOp(sessionId, "REJECTED_MALFORMED", null, `consolidator threw: ${reason}`, null, nowMs);
      return {
        sessionId,
        storedExcerptIds: stored.map((s) => s.excerptId),
        appliedOps: [{ action: "REJECTED_MALFORMED", reason }],
      };
    }

    const parsed = parseProposals(rawOps);
    if (!parsed.ok) {
      this.store.logOp(sessionId, "REJECTED_MALFORMED", null, parsed.reason, rawOps, nowMs);
      return {
        sessionId,
        storedExcerptIds: stored.map((s) => s.excerptId),
        appliedOps: [{ action: "REJECTED_MALFORMED", reason: parsed.reason }],
      };
    }

    const defaultExcerptIds = stored.map((s) => s.excerptId);
    const maxTurn = Math.max(...stored.map((s) => s.turnIndex));
    const appliedOps: Array<{ readonly action: MemoryOpAction | "REJECTED_MALFORMED"; readonly itemId?: string; readonly reason?: string }> = [];

    for (const op of parsed.ops) {
      if (op.action === "NOOP") {
        this.store.logOp(sessionId, "NOOP", op.targetItemId ?? null, null, op, nowMs);
        appliedOps.push({ action: "NOOP" });
        continue;
      }

      const linkedIds = op.sourceExcerptIds && op.sourceExcerptIds.length > 0 ? op.sourceExcerptIds : defaultExcerptIds;

      if (op.action === "ADD" && op.summary) {
        const vec = normalizeVector(await this.embedder.embedPassage(op.summary));
        const created = this.store.addItem(sessionId, op.summary, vec, maxTurn, linkedIds, nowMs);
        if (!created) {
          const reason = `ADD has no valid parent excerpts in session ${sessionId}`;
          this.store.logOp(sessionId, "REJECTED_MALFORMED", null, reason, op, nowMs);
          appliedOps.push({ action: "REJECTED_MALFORMED", reason });
          continue;
        }
        this.store.logOp(sessionId, "ADD", created.itemId, null, op, nowMs);
        appliedOps.push({ action: "ADD", itemId: created.itemId });
        continue;
      }

      if (op.action === "UPDATE" && op.targetItemId && op.summary) {
        const target = this.store.getActiveItemById(sessionId, op.targetItemId, this.embedder.dim);
        if (!target) {
          const reason = `UPDATE target ${op.targetItemId} not active in session ${sessionId}`;
          this.store.logOp(sessionId, "REJECTED_MALFORMED", op.targetItemId, reason, op, nowMs);
          appliedOps.push({ action: "REJECTED_MALFORMED", itemId: op.targetItemId, reason });
          continue;
        }
        const vec = normalizeVector(await this.embedder.embedPassage(op.summary));
        const updated = this.store.updateItem(sessionId, op.targetItemId, op.summary, vec, maxTurn, linkedIds, nowMs);
        if (updated) {
          this.store.logOp(sessionId, "UPDATE", updated.itemId, null, op, nowMs);
          appliedOps.push({ action: "UPDATE", itemId: updated.itemId });
        }
        continue;
      }

      if (op.action === "DELETE" && op.targetItemId) {
        const ok = this.store.deleteItem(sessionId, op.targetItemId, nowMs);
        if (!ok) {
          const reason = `DELETE target ${op.targetItemId} not active in session ${sessionId}`;
          this.store.logOp(sessionId, "REJECTED_MALFORMED", op.targetItemId, reason, op, nowMs);
          appliedOps.push({ action: "REJECTED_MALFORMED", itemId: op.targetItemId, reason });
        } else {
          this.store.logOp(sessionId, "DELETE", op.targetItemId, null, op, nowMs);
          appliedOps.push({ action: "DELETE", itemId: op.targetItemId });
        }
      }
    }

    this.invalidateSessionCache(sessionId);
    return { sessionId, storedExcerptIds: defaultExcerptIds, appliedOps };
  }

  private getCachedActiveItems(sessionId: string): MemoryItemRecord[] {
    let items = this.sessionCache.get(sessionId);
    if (!items) {
      items = this.store.getActiveItems(sessionId, this.embedder.dim);
      this.sessionCache.set(sessionId, items);
    }
    return items;
  }

  private invalidateSessionCache(sessionId: string): void {
    this.sessionCache.delete(sessionId);
  }

  private enqueueSession<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.sessionQueues.get(sessionId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.reindexBarrier)
      .then(task);
    this.sessionQueues.set(sessionId, next);
    const cleanup = () => {
      if (this.sessionQueues.get(sessionId) === next) {
        this.sessionQueues.delete(sessionId);
      }
    };
    next.then(cleanup, cleanup);
    return next;
  }
}
