// P-0001, D-0001, F-0003
import { randomUUID } from "node:crypto";
import {
  cosineSimilarityNormalized,
  hashNormalizedText,
  type DecisionEngine,
  type EmbeddingProvider,
} from "@qi/local-ai";
import type {
  Gate1Decision,
  KnowledgeNodeRecord,
  KnowledgeReviewer,
  KnowledgeStore,
  ReviewCandidateNode,
  ReviewRelationType,
  TriggerSource,
} from "./types.js";

const MIN_BODY_RAW_CHARS = 40;
const MIN_BODY_INFO_UNITS = 100;
const MAX_BODY_CHARS = 800;
const MIN_INDEPENDENT_SESSIONS = 3;
const ACTIVE_SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;

function isValidBodyLength(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_BODY_RAW_CHARS || trimmed.length > MAX_BODY_CHARS) return false;
  let cjk = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
  }
  return trimmed.length - cjk + cjk * 3 >= MIN_BODY_INFO_UNITS;
}

const VALID_REVIEW_RELATIONS = new Set<ReviewRelationType>([
  "DUPLICATE",
  "SUPERSEDES",
  "CONFLICTS_WITH",
  "REFINES",
  "COMPLEMENTS",
  "NONE",
]);

function sessionHookId(sessionId: string): string {
  return `session:${sessionId}`;
}

export interface Gate2Deps {
  readonly store: KnowledgeStore;
  readonly embedder: EmbeddingProvider;
  readonly decisionEngine: DecisionEngine;
  readonly reviewer: KnowledgeReviewer;
}

export interface Gate2Outcome {
  readonly duplicateNodeIds: string[];
  readonly promotedNodeIds: string[];
  readonly blockedFactMutations: string[];
  readonly arbitrationIds: string[];
  readonly rejectedEdges: number;
}

function selectGate2Candidates(store: KnowledgeStore, candidate: KnowledgeNodeRecord): ReviewCandidateNode[] {
  const validated = store
    .listNodesByStates(["validated", "stale"])
    .filter((n) => n.id !== candidate.id)
    .map((n) => ({
      node: n,
      similarity: cosineSimilarityNormalized(candidate.embedding, n.embedding),
    }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 7);

  const drafts = store
    .listNodesByStates(["draft"])
    .filter((n) => n.id !== candidate.id)
    .map((n) => ({
      node: n,
      similarity: cosineSimilarityNormalized(candidate.embedding, n.embedding),
    }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 3);

  return [...validated, ...drafts]
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 10)
    .map(({ node, similarity }) => ({
      id: node.id,
      kind: node.kind,
      state: node.state,
      title: node.title,
      summary: node.summary,
      body: store.getContentBlob(node.blobId)?.content ?? "",
      validFrom: node.validFrom,
      similarity,
    }));
}

function pushPromotedToActiveSessions(
  store: KnowledgeStore,
  nodeId: string,
  sourceSessionId: string,
  now: number,
): void {
  const activeSessions = store.listActiveSessionIds(now - ACTIVE_SESSION_WINDOW_MS);
  for (const activeId of activeSessions) {
    if (activeId === sourceSessionId) continue;
    store.addNodeHook(nodeId, sessionHookId(activeId), "recalled", now);
  }
}

export async function runGate2ForCandidate(
  deps: Gate2Deps,
  input: {
    readonly candidateId: string;
    readonly sessionId: string;
    readonly hookId: string;
    readonly gate1: Gate1Decision;
    readonly trigger: TriggerSource;
    readonly now: number;
  },
): Promise<Gate2Outcome> {
  const { candidateId, sessionId, hookId, gate1, trigger, now } = input;
  const duplicateNodeIds: string[] = [];
  const promotedNodeIds: string[] = [];
  const blockedFactMutations: string[] = [];
  const arbitrationIds: string[] = [];
  let rejectedEdges = 0;

  const candidate = deps.store.getKnowledgeNode(candidateId);
  if (!candidate) {
    return { duplicateNodeIds, promotedNodeIds, blockedFactMutations, arbitrationIds, rejectedEdges };
  }
  const candidateBlob = deps.store.getContentBlob(candidate.blobId);
  const candidateBody = candidateBlob?.content ?? "";
  const inputHash = hashNormalizedText(`${candidate.title}\n${candidateBody}`);

  try {
    const preFilter = await deps.decisionEngine.choice({
      state: { title: candidate.title, summary: candidate.summary, body: candidateBody, kind: candidate.kind },
      instruction:
        "Decide whether this candidate knowledge item is reusable across sessions or one-off local session trivia.",
      options: ["promote_candidate", "reject_local_trivia"] as const,
    });
    const passed = preFilter.ok && preFilter.choice === "promote_candidate";
    deps.store.insertGateLog({
      id: `glog_${randomUUID()}`,
      sessionId,
      stage: "gate2_prefilter",
      inputHash,
      scoresJson: JSON.stringify({ ok: preFilter.ok, confidence: preFilter.confidence, choice: preFilter.choice }),
      decision: passed ? "PASS" : "DROP",
      reason: preFilter.error ?? "gate2_choice",
      createdAt: now,
    });
    if (!passed) {
      return { duplicateNodeIds, promotedNodeIds, blockedFactMutations, arbitrationIds, rejectedEdges };
    }
  } catch (error) {
    deps.store.insertGateLog({
      id: `glog_${randomUUID()}`,
      sessionId,
      stage: "gate2_prefilter",
      inputHash,
      scoresJson: "{}",
      decision: "DROP",
      reason: `prefilter_error:${error instanceof Error ? error.message : String(error)}`,
      createdAt: now,
    });
    return { duplicateNodeIds, promotedNodeIds, blockedFactMutations, arbitrationIds, rejectedEdges };
  }

  const existingCandidates = selectGate2Candidates(deps.store, candidate);
  const allowedTargets = new Map<string, KnowledgeNodeRecord>();
  for (const item of existingCandidates) {
    const fullNode = deps.store.getKnowledgeNode(item.id);
    if (fullNode) allowedTargets.set(item.id, fullNode);
  }

  let review;
  try {
    review = await deps.reviewer.review({
      candidate: {
        id: candidate.id,
        kind: candidate.kind,
        title: candidate.title,
        summary: candidate.summary,
        body: candidateBody,
        validFrom: candidate.validFrom,
        sourceTrigger: trigger,
      },
      existingCandidates,
    });
  } catch (error) {
    deps.store.insertGateLog({
      id: `glog_${randomUUID()}`,
      sessionId,
      stage: "gate2_review",
      inputHash,
      scoresJson: "{}",
      decision: "ERROR",
      reason: `reviewer_error:${error instanceof Error ? error.message : String(error)}`,
      createdAt: now,
    });
    return { duplicateNodeIds, promotedNodeIds, blockedFactMutations, arbitrationIds, rejectedEdges };
  }

  if (!review || !Array.isArray(review.relations)) {
    return { duplicateNodeIds, promotedNodeIds, blockedFactMutations, arbitrationIds, rejectedEdges };
  }

  let effectiveValidFrom = candidate.validFrom;
  if (typeof review.validFrom === "number" && Number.isFinite(review.validFrom)) {
    effectiveValidFrom = review.validFrom;
  }

  const generalizedTitle = review.generalizedTitle?.trim() || candidate.title;
  const generalizedSummary = review.generalizedSummary?.trim() || candidate.summary;
  const generalizedBody =
    review.generalizedBody && isValidBodyLength(review.generalizedBody)
      ? review.generalizedBody.trim()
      : candidateBody;

  let updatedEmbedding = candidate.embedding;
  if (
    generalizedTitle !== candidate.title ||
    generalizedSummary !== candidate.summary ||
    generalizedBody !== candidateBody
  ) {
    updatedEmbedding = await deps.embedder.embedPassage(
      `${generalizedTitle}\n${generalizedSummary}\n${generalizedBody}`,
    );
  }

  let mergedDuplicateTargetId: string | null = null;
  let blockedFact = false;
  const supersedeTargets: KnowledgeNodeRecord[] = [];
  const conflictTargets: { readonly target: KnowledgeNodeRecord; readonly reason: string }[] = [];
  const relTargets: {
    readonly target: KnowledgeNodeRecord;
    readonly type: "REFINES" | "COMPLEMENTS";
    readonly reason: string;
  }[] = [];

  for (const edge of review.relations) {
    if (!edge || typeof edge.relation !== "string" || !VALID_REVIEW_RELATIONS.has(edge.relation)) {
      rejectedEdges += 1;
      continue;
    }
    if (edge.relation === "NONE") continue;
    const targetId = edge.targetNodeId?.trim();
    if (!targetId || targetId === candidate.id || !allowedTargets.has(targetId)) {
      rejectedEdges += 1;
      deps.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId,
        stage: "gate2_guard",
        inputHash,
        scoresJson: JSON.stringify({ relation: edge.relation, targetId: targetId ?? null }),
        decision: "REJECT_EDGE",
        reason: targetId === candidate.id ? "self_loop_rejected" : "hallucinated_or_out_of_topk_target",
        createdAt: now,
      });
      continue;
    }
    const target = allowedTargets.get(targetId)!;

    if (edge.relation === "DUPLICATE") {
      if (!mergedDuplicateTargetId) {
        mergedDuplicateTargetId = target.id;
      }
      continue;
    }
    if (target.state !== "validated" && target.state !== "stale") {
      rejectedEdges += 1;
      continue;
    }
    if (edge.relation === "SUPERSEDES") {
      if (effectiveValidFrom < target.validFrom) {
        rejectedEdges += 1;
        deps.store.insertGateLog({
          id: `glog_${randomUUID()}`,
          sessionId,
          stage: "gate2_guard",
          inputHash,
          scoresJson: JSON.stringify({
            candidateValidFrom: effectiveValidFrom,
            targetValidFrom: target.validFrom,
            targetId: target.id,
          }),
          decision: "REJECT_EDGE",
          reason: "time_travel_supersedes_rejected",
          createdAt: now,
        });
        continue;
      }
      if (
        target.kind === "fact" &&
        trigger !== "explicit_user_correction" &&
        trigger !== "human_approval"
      ) {
        blockedFact = true;
        blockedFactMutations.push(target.id);
        conflictTargets.push({ target, reason: "fact_mutation_blocked" });
        deps.store.insertGateLog({
          id: `glog_${randomUUID()}`,
          sessionId,
          stage: "gate2_guard",
          inputHash,
          scoresJson: JSON.stringify({ targetId: target.id, trigger }),
          decision: "BLOCK_FACT_MUTATION",
          reason: "fact_immutable_without_user_correction",
          createdAt: now,
        });
        continue;
      }
      supersedeTargets.push(target);
      continue;
    }
    if (edge.relation === "CONFLICTS_WITH") {
      conflictTargets.push({ target, reason: edge.reason ?? "reviewer_conflict" });
      continue;
    }
    if (edge.relation === "REFINES" || edge.relation === "COMPLEMENTS") {
      relTargets.push({ target, type: edge.relation, reason: edge.reason ?? "" });
    }
  }

  if (mergedDuplicateTargetId) {
    const target = allowedTargets.get(mergedDuplicateTargetId)!;
    deps.store.runInTransaction(() => {
      for (const rel of relTargets) {
        if (rel.type === "REFINES" && rel.target.id !== target.id) {
          deps.store.insertEdge({
            id: `ke_${randomUUID()}`,
            srcId: target.id,
            dstId: rel.target.id,
            edgeType: "REFINES",
            dstKind: "knowledge",
            createdAt: now,
            metadataJson: JSON.stringify({ reason: rel.reason }),
          });
        }
      }
      deps.store.addNodeHook(target.id, hookId, "produced", now);
      deps.store.transitionNodeState(candidate.id, "collapsed", now);
      if (target.state === "draft") {
        const independentCount = deps.store.countIndependentProducedSessions(target.id);
        const allowDirectBypass =
          trigger === "explicit_user_correction" ||
          trigger === "human_approval" ||
          (target.kind === "fact" && gate1 === "PASS_DIRECT");
        if (independentCount >= MIN_INDEPENDENT_SESSIONS || allowDirectBypass) {
          deps.store.transitionNodeState(target.id, "validated", now);
          promotedNodeIds.push(target.id);
        }
      }
    });
    duplicateNodeIds.push(target.id);
    if (promotedNodeIds.includes(target.id)) {
      pushPromotedToActiveSessions(deps.store, target.id, sessionId, now);
    }
    return { duplicateNodeIds, promotedNodeIds, blockedFactMutations, arbitrationIds, rejectedEdges };
  }

  deps.store.runInTransaction(() => {
    if (
      generalizedTitle !== candidate.title ||
      generalizedSummary !== candidate.summary ||
      generalizedBody !== candidateBody ||
      effectiveValidFrom !== candidate.validFrom
    ) {
      const updatedBlob = deps.store.putContentBlob(generalizedBody, now);
      deps.store.updateKnowledgeNodeContent({
        id: candidate.id,
        title: generalizedTitle,
        summary: generalizedSummary,
        blobId: updatedBlob.blobId,
        embedding: updatedEmbedding,
        validFrom: effectiveValidFrom,
        updatedAt: now,
      });
    }

    for (const rel of relTargets) {
      deps.store.insertEdge({
        id: `ke_${randomUUID()}`,
        srcId: candidate.id,
        dstId: rel.target.id,
        edgeType: rel.type,
        dstKind: "knowledge",
        createdAt: now,
        metadataJson: JSON.stringify({ reason: rel.reason }),
      });
    }

    for (const conflict of conflictTargets) {
      deps.store.insertEdge({
        id: `ke_${randomUUID()}`,
        srcId: candidate.id,
        dstId: conflict.target.id,
        edgeType: "CONFLICTS_WITH",
        dstKind: "knowledge",
        createdAt: now,
        metadataJson: JSON.stringify({ reason: conflict.reason }),
      });
      const arbId = `arb_${randomUUID()}`;
      deps.store.enqueueArbitration({
        id: arbId,
        srcNodeId: candidate.id,
        dstNodeId: conflict.target.id,
        reason: conflict.reason,
        status: "open",
        createdAt: now,
        resolvedAt: null,
      });
      arbitrationIds.push(arbId);
    }

    const independentCount = deps.store.countIndependentProducedSessions(candidate.id);
    const allowDirectBypass =
      trigger === "explicit_user_correction" ||
      trigger === "human_approval" ||
      (candidate.kind === "fact" && gate1 === "PASS_DIRECT");
    const canPromote =
      !blockedFact &&
      (allowDirectBypass || independentCount >= MIN_INDEPENDENT_SESSIONS);

    if (canPromote) {
      deps.store.transitionNodeState(candidate.id, "validated", now);
      promotedNodeIds.push(candidate.id);
      for (const oldNode of supersedeTargets) {
        deps.store.insertEdge({
          id: `ke_${randomUUID()}`,
          srcId: candidate.id,
          dstId: oldNode.id,
          edgeType: "SUPERSEDES",
          dstKind: "knowledge",
          createdAt: now,
          metadataJson: JSON.stringify({ trigger }),
        });
        deps.store.transitionNodeState(oldNode.id, "superseded", now, effectiveValidFrom);
      }
    }
  });

  if (promotedNodeIds.includes(candidate.id)) {
    pushPromotedToActiveSessions(deps.store, candidate.id, sessionId, now);
  }

  return { duplicateNodeIds, promotedNodeIds, blockedFactMutations, arbitrationIds, rejectedEdges };
}
