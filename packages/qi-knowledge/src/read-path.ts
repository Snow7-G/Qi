// P-0001, D-0001, F-0003
import {
  cosineSimilarityNormalized,
  mmrRerank,
  type Clock,
  type EmbeddingProvider,
} from "@qi/local-ai";
import type {
  ConflictAlertItem,
  KnowledgeNodeRecord,
  KnowledgeReadResult,
  KnowledgeStore,
  MountSubgraphResult,
  ReadRecipe,
} from "./types.js";

const TRIVIAL_CHITCHAT_RE =
  /^(hi|hello|hey|ok|okay|thanks|thank you|thx|yo|sup|good morning|good evening|你好|您好|嗨|嗯|好的|谢谢|收到|哈哈)[!！。.?？\s]*$/i;

function sessionHookId(sessionId: string): string {
  return `session:${sessionId}`;
}

export function isSubstantiveQuery(query: string): boolean {
  const trimmed = query.trim();
  if (trimmed.length < 6) return false;
  if (TRIVIAL_CHITCHAT_RE.test(trimmed)) return false;
  return true;
}

function isWithinDualTimeWindow(node: KnowledgeNodeRecord, nowMs: number): boolean {
  if (node.validFrom > nowMs) return false;
  if (node.validTo !== null && node.validTo <= nowMs) return false;
  return true;
}

export interface ReadPathDeps {
  readonly store: KnowledgeStore;
  readonly embedder: EmbeddingProvider;
  readonly clock: Clock;
  readonly getThreshold: () => number;
  readonly ensureVectorSpaceLocked: () => Promise<void>;
}

export interface RetrieveOptions {
  readonly topK?: number;
  readonly fullBodyCount?: number;
  readonly recipe?: ReadRecipe;
  readonly mmrLambda?: number;
}

export class KnowledgeReadPath {
  private globalScanCount = 0;
  private readonly mountQueues = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: ReadPathDeps) {}

  getGlobalScanCount(): number {
    return this.globalScanCount;
  }

  resetGlobalScanCount(): void {
    this.globalScanCount = 0;
  }

  mountSessionSubgraph(
    sessionId: string,
    query: string,
    maxMount = 12,
  ): Promise<MountSubgraphResult> {
    const prev = this.mountQueues.get(sessionId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.mountSessionSubgraphSerialized(sessionId, query, maxMount));
    this.mountQueues.set(sessionId, next);
    const cleanup = () => {
      if (this.mountQueues.get(sessionId) === next) {
        this.mountQueues.delete(sessionId);
      }
    };
    next.then(cleanup, cleanup);
    return next;
  }

  private async mountSessionSubgraphSerialized(
    sessionId: string,
    query: string,
    maxMount = 12,
  ): Promise<MountSubgraphResult> {
    await this.deps.ensureVectorSpaceLocked();
    const now = this.deps.clock.now();
    const hookId = sessionHookId(sessionId);
    const state = this.deps.store.getSessionState(sessionId) ?? {
      sessionId,
      lastDreamedTurnRef: null,
      pendingTurns: 0,
      lastActivityAt: now,
      initMountState: "unmounted" as const,
      emptyMountAttempts: 0,
    };

    if (state.initMountState === "mounted" || state.initMountState === "exhausted") {
      return {
        sessionId,
        performed: false,
        attachedNodeIds: [],
        initMountState: state.initMountState,
        emptyMountAttempts: state.emptyMountAttempts,
      };
    }

    const existingCount = this.deps.store.countSubgraphNodes(hookId, ["validated", "stale"]);
    if (existingCount > 0) {
      this.deps.store.upsertSessionState({
        ...state,
        lastActivityAt: now,
        initMountState: "mounted",
      });
      return {
        sessionId,
        performed: false,
        attachedNodeIds: [],
        initMountState: "mounted",
        emptyMountAttempts: state.emptyMountAttempts,
      };
    }

    if (!isSubstantiveQuery(query)) {
      const nextAttempts = Math.max(1, state.emptyMountAttempts);
      this.deps.store.upsertSessionState({
        ...state,
        lastActivityAt: now,
        initMountState: "unmounted",
        emptyMountAttempts: nextAttempts,
      });
      return {
        sessionId,
        performed: false,
        attachedNodeIds: [],
        initMountState: "unmounted",
        emptyMountAttempts: nextAttempts,
      };
    }

    this.globalScanCount += 1;
    const threshold = this.deps.getThreshold();
    const queryVec = await this.deps.embedder.embedQuery(query);
    const globals = this.deps.store
      .listNodesByStates(["validated"])
      .filter((n) => isWithinDualTimeWindow(n, now));

    const scored = globals
      .map((node) => ({
        node,
        similarity: cosineSimilarityNormalized(queryVec, node.embedding),
      }))
      .filter((entry) => entry.similarity >= threshold)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, maxMount);

    const attachedNodeIds: string[] = [];
    this.deps.store.runInTransaction(() => {
      for (const entry of scored) {
        if (this.deps.store.addNodeHook(entry.node.id, hookId, "recalled", now)) {
          attachedNodeIds.push(entry.node.id);
        }
      }
      const attempts = state.emptyMountAttempts + 1;
      const nextMountState =
        attachedNodeIds.length > 0 ? "mounted" : attempts >= 2 ? "exhausted" : "unmounted";
      this.deps.store.upsertSessionState({
        ...state,
        lastActivityAt: now,
        initMountState: nextMountState,
        emptyMountAttempts: attempts,
      });
    });

    const updated = this.deps.store.getSessionState(sessionId)!;
    return {
      sessionId,
      performed: true,
      attachedNodeIds,
      initMountState: updated.initMountState,
      emptyMountAttempts: updated.emptyMountAttempts,
    };
  }

  async retrieveFromSubgraph(
    sessionId: string,
    query: string,
    options: RetrieveOptions = {},
  ): Promise<KnowledgeReadResult> {
    const startTotal = performance.now();
    await this.deps.ensureVectorSpaceLocked();
    const now = this.deps.clock.now();
    const topK = options.topK ?? 8;
    const fullBodyCount = options.fullBodyCount ?? 3;
    const mmrLambda = options.mmrLambda ?? 0.72;
    const threshold = this.deps.getThreshold();
    const hookId = sessionHookId(sessionId);

    const subgraphNodes = this.deps.store
      .getSubgraphNodes(hookId, ["validated", "stale"])
      .filter((node) => isWithinDualTimeWindow(node, now));

    if (subgraphNodes.length === 0 || !query.trim()) {
      return {
        sessionId,
        markdown: "",
        matchedNodeIds: [],
        fullBodyNodeIds: [],
        neighborNodeIds: [],
        conflictAlerts: [],
        scannedCount: subgraphNodes.length,
        cosineMs: 0,
        totalMs: performance.now() - startTotal,
      };
    }

    const queryVec = await this.deps.embedder.embedQuery(query);
    const startCosine = performance.now();
    const matched: { readonly node: KnowledgeNodeRecord; readonly similarity: number; readonly score: number }[] = [];
    for (const node of subgraphNodes) {
      const similarity = cosineSimilarityNormalized(queryVec, node.embedding);
      if (similarity < threshold) continue;
      const kindWeight = node.kind === "fact" ? 1.0 : 0.85;
      const ageDays = Math.max(0, (now - node.updatedAt) / (24 * 60 * 60 * 1000));
      const recency = 1 / (1 + ageDays / 30);
      const hitBoost = Math.min(1, node.hitCount / 10);
      const stalePenalty = node.state === "stale" ? -0.12 : 0;
      const score = 0.65 * similarity + 0.15 * kindWeight + 0.1 * recency + 0.1 * hitBoost + stalePenalty;
      matched.push({ node, similarity, score });
    }
    const cosineMs = performance.now() - startCosine;

    if (matched.length === 0) {
      return {
        sessionId,
        markdown: "",
        matchedNodeIds: [],
        fullBodyNodeIds: [],
        neighborNodeIds: [],
        conflictAlerts: [],
        scannedCount: subgraphNodes.length,
        cosineMs,
        totalMs: performance.now() - startTotal,
      };
    }

    const reranked = mmrRerank(
      matched.map((m) => ({
        item: m.node,
        score: m.score,
        vector: m.node.embedding,
      })),
      { topK, lambda: mmrLambda },
    );

    const primaryNodes = reranked.map((r) => r.item);
    const primaryIds = primaryNodes.map((n) => n.id);
    const primaryIdSet = new Set(primaryIds);
    const subgraphIdSet = new Set(subgraphNodes.map((n) => n.id));

    const edges = this.deps.store.listEdgesForNodes(primaryIds, [
      "REFINES",
      "COMPLEMENTS",
      "CONFLICTS_WITH",
    ]);

    const neighborMap = new Map<string, KnowledgeNodeRecord>();
    const conflictAlerts: ConflictAlertItem[] = [];
    const seenConflicts = new Set<string>();

    for (const edge of edges) {
      if (edge.dstKind !== "knowledge") continue;
      const primaryId = primaryIdSet.has(edge.srcId) ? edge.srcId : edge.dstId;
      const otherId = edge.srcId === primaryId ? edge.dstId : edge.srcId;
      const otherNode = this.deps.store.getKnowledgeNode(otherId);
      if (!otherNode) continue;

      if (edge.edgeType === "CONFLICTS_WITH") {
        if (otherNode.state === "collapsed" || otherNode.state === "superseded") continue;
        const pairKey = [primaryId, otherId].sort().join("::");
        if (seenConflicts.has(pairKey)) continue;
        seenConflicts.add(pairKey);
        conflictAlerts.push({
          edgeId: edge.id,
          primaryNodeId: primaryId,
          conflictingNodeId: otherNode.id,
          conflictingKind: otherNode.kind,
          conflictingState: otherNode.state,
          conflictingTitle: otherNode.title,
          conflictingSummary: otherNode.summary,
        });
        continue;
      }

      if (
        !primaryIdSet.has(otherNode.id) &&
        subgraphIdSet.has(otherNode.id) &&
        (otherNode.state === "validated" || otherNode.state === "stale") &&
        isWithinDualTimeWindow(otherNode, now)
      ) {
        neighborMap.set(otherNode.id, otherNode);
      }
    }

    const fullBodyNodes = primaryNodes.slice(0, fullBodyCount);
    const summaryNodes = [...primaryNodes.slice(fullBodyCount), ...neighborMap.values()];
    const markdown = this.renderMarkdown(fullBodyNodes, summaryNodes, conflictAlerts);

    const hitIds = primaryNodes.map((n) => n.id);
    queueMicrotask(() => {
      try {
        this.deps.store.incrementHitCount(hitIds, now);
      } catch {
        void 0;
      }
    });

    return {
      sessionId,
      markdown,
      matchedNodeIds: primaryIds,
      fullBodyNodeIds: fullBodyNodes.map((n) => n.id),
      neighborNodeIds: [...neighborMap.keys()],
      conflictAlerts,
      scannedCount: subgraphNodes.length,
      cosineMs,
      totalMs: performance.now() - startTotal,
    };
  }

  private renderMarkdown(
    fullBodyNodes: readonly KnowledgeNodeRecord[],
    summaryNodes: readonly KnowledgeNodeRecord[],
    conflictAlerts: readonly ConflictAlertItem[],
  ): string {
    const lines: string[] = ["## 相关知识"];
    for (const node of fullBodyNodes) {
      const tag = node.kind === "fact" ? "[事实]" : "[经验]";
      const stalePrefix = node.state === "stale" ? "🕒 " : "";
      const body = this.deps.store.getContentBlob(node.blobId)?.content ?? node.summary;
      lines.push(`### ${stalePrefix}${tag} ${node.title} (id: ${node.id})`);
      lines.push(body);
    }
    if (summaryNodes.length > 0) {
      lines.push("### 关联索引（可调用 get_leaf_content 查看全文）");
      for (const node of summaryNodes) {
        const tag = node.kind === "fact" ? "[事实]" : "[经验]";
        const stalePrefix = node.state === "stale" ? "🕒 " : "";
        lines.push(`- ${stalePrefix}${tag} **${node.title}**: ${node.summary} (id: \`${node.id}\`)`);
      }
    }
    if (conflictAlerts.length > 0) {
      lines.push("### ⚠️ 知识冲突警示");
      for (const alert of conflictAlerts) {
        const tag = alert.conflictingKind === "fact" ? "[事实]" : "[经验]";
        lines.push(
          `- 节点 \`${alert.primaryNodeId}\` 与 ${tag} **${alert.conflictingTitle}** (\`${alert.conflictingNodeId}\`, state=${alert.conflictingState}) 存在未解决冲突：${alert.conflictingSummary}`,
        );
      }
    }
    return lines.join("\n");
  }
}
