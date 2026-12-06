// P-0001, D-0001, F-0003
import { randomUUID } from "node:crypto";
import {
  hashNormalizedText,
  isValidUnitScore,
  type Clock,
  type DecisionEngine,
  type EmbeddingProvider,
} from "@qi/local-ai";
import { runGate2ForCandidate } from "./gate2.js";
import type {
  DialogueTurnInput,
  ExtractedKnowledgeCandidate,
  Gate1Decision,
  Gate1Scores,
  KnowledgeExtractor,
  KnowledgeReviewer,
  KnowledgeStore,
  PrecipitationResult,
  RawFactType,
  TriggerSource,
} from "./types.js";

const MIN_RAW_CHARS = 30;
const MIN_BODY_RAW_CHARS = 40;
const MIN_BODY_INFO_UNITS = 100;
const MAX_BODY_CHARS = 800;

function bodyInfoUnits(text: string): number {
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
  }
  return text.length - cjk + cjk * 3;
}

const GATE1_DIMENSIONS = [
  { name: "task_relevance", instruction: "Is this turn tied to an actual task or technical problem?" },
  { name: "novelty", instruction: "Does this turn add non-trivial new knowledge?" },
  { name: "reusability", instruction: "Will this knowledge help future cross-session tasks?" },
  { name: "storage_value", instruction: "Is this worth storing permanently in the knowledge graph?" },
  { name: "verified_resolution", instruction: "Was the solution or fact conclusively verified?" },
] as const;

function sessionHookId(sessionId: string): string {
  return `session:${sessionId}`;
}

function coolAfterMsForType(rawFactType: RawFactType, nowMs: number): number {
  if (rawFactType === "user_correction") return nowMs + 90 * 24 * 60 * 60 * 1000;
  if (rawFactType === "tool_evidence") return nowMs + 7 * 24 * 60 * 60 * 1000;
  return nowMs + 14 * 24 * 60 * 60 * 1000;
}

function buildRawText(turn: DialogueTurnInput): string {
  const parts = [`User: ${turn.userText.trim()}`, `Assistant: ${turn.assistantText.trim()}`];
  if (turn.toolSummary && turn.toolSummary.trim()) {
    parts.push(`Tools: ${turn.toolSummary.trim()}`);
  }
  return parts.join("\n");
}

function routeGate1(scores: Gate1Scores, trigger: TriggerSource): Gate1Decision {
  const avg =
    (scores.taskRelevance +
      scores.novelty +
      scores.reusability +
      scores.storageValue +
      scores.verifiedResolution) /
    5;
  if (scores.verifiedResolution < 0.45 || scores.storageValue < 0.45 || avg < 0.5) {
    return "DROP";
  }
  if (
    (trigger === "explicit_user_correction" || trigger === "human_approval") &&
    scores.verifiedResolution >= 0.6 &&
    scores.storageValue >= 0.55
  ) {
    return "PASS_DIRECT";
  }
  if (scores.verifiedResolution >= 0.8 && scores.reusability >= 0.75 && scores.storageValue >= 0.75) {
    return "PASS_DIRECT";
  }
  return "PASS_OBSERVE";
}

function isValidCandidate(c: ExtractedKnowledgeCandidate): boolean {
  if (c.kind !== "fact" && c.kind !== "experience") return false;
  if (!c.title.trim() || !c.summary.trim()) return false;
  const trimmed = c.body.trim();
  if (trimmed.length < MIN_BODY_RAW_CHARS || trimmed.length > MAX_BODY_CHARS) return false;
  return bodyInfoUnits(trimmed) >= MIN_BODY_INFO_UNITS;
}

export interface WritePathDeps {
  readonly store: KnowledgeStore;
  readonly embedder: EmbeddingProvider;
  readonly decisionEngine: DecisionEngine;
  readonly extractor: KnowledgeExtractor;
  readonly reviewer: KnowledgeReviewer;
  readonly clock: Clock;
  readonly ensureVectorSpaceLocked: () => Promise<void>;
}

export class KnowledgeWritePath {
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: WritePathDeps) {}

  precipitateTurn(turn: DialogueTurnInput, trigger: TriggerSource): Promise<PrecipitationResult> {
    const run = this.writeChain
      .catch(() => undefined)
      .then(() => this.precipitateTurnLocked(turn, trigger));
    this.writeChain = run;
    return run;
  }

  private async precipitateTurnLocked(
    turn: DialogueTurnInput,
    trigger: TriggerSource,
  ): Promise<PrecipitationResult> {
    await this.deps.ensureVectorSpaceLocked();
    const now = turn.timestamp ?? this.deps.clock.now();
    const rawText = buildRawText(turn);
    const inputHash = hashNormalizedText(rawText);
    const hookId = sessionHookId(turn.sessionId);

    const existingFact = this.deps.store.findRawFactByKey(turn.sessionId, turn.turnRef, inputHash);
    if (existingFact) {
      this.deps.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId: turn.sessionId,
        stage: "gate1_precheck",
        inputHash,
        scoresJson: "{}",
        decision: "DROP",
        reason: "duplicate_raw_fact",
        createdAt: now,
      });
      return this.emptyResult(turn.sessionId, trigger, "DROP");
    }

    if (rawText.trim().length < MIN_RAW_CHARS) {
      this.deps.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId: turn.sessionId,
        stage: "gate1_precheck",
        inputHash,
        scoresJson: JSON.stringify({ charLen: rawText.trim().length }),
        decision: "DROP",
        reason: "below_min_length",
        createdAt: now,
      });
      return this.emptyResult(turn.sessionId, trigger, "DROP");
    }

    const gate1 = await this.evaluateGate1(turn.sessionId, rawText, inputHash, trigger, now);
    if (gate1 === "DROP") {
      return this.emptyResult(turn.sessionId, trigger, "DROP");
    }

    let extracted: readonly ExtractedKnowledgeCandidate[];
    try {
      extracted = await this.deps.extractor.extract({
        rawText,
        sourceTrigger: trigger,
        sessionId: turn.sessionId,
      });
    } catch (error) {
      this.deps.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId: turn.sessionId,
        stage: "gate1_extract",
        inputHash,
        scoresJson: "{}",
        decision: "DROP",
        reason: `extractor_error:${error instanceof Error ? error.message : String(error)}`,
        createdAt: now,
      });
      return this.emptyResult(turn.sessionId, trigger, gate1);
    }

    const rawFactType: RawFactType =
      turn.rawFactType ?? (trigger === "explicit_user_correction" ? "user_correction" : "dialogue_turn");
    const rawFactId = `rf_${randomUUID()}`;
    this.deps.store.runInTransaction(() => {
      const rawBlob = this.deps.store.putContentBlob(rawText, now);
      this.deps.store.insertRawFact({
        id: rawFactId,
        blobId: rawBlob.blobId,
        sessionId: turn.sessionId,
        turnRef: turn.turnRef,
        rawFactType,
        contentHash: inputHash,
        coolingState: "hot",
        createdAt: now,
        coolAfter: coolAfterMsForType(rawFactType, now),
      });
    });

    if (!Array.isArray(extracted) || extracted.length === 0) {
      return { ...this.emptyResult(turn.sessionId, trigger, gate1), rawFactId };
    }

    const createdNodeIds: string[] = [];
    const duplicateNodeIds: string[] = [];
    const promotedNodeIds: string[] = [];
    const blockedFactMutations: string[] = [];
    const arbitrationIds: string[] = [];
    let rejectedEdges = 0;

    for (const candidate of extracted) {
      if (!isValidCandidate(candidate)) {
        this.deps.store.insertGateLog({
          id: `glog_${randomUUID()}`,
          sessionId: turn.sessionId,
          stage: "gate1_validate",
          inputHash,
          scoresJson: JSON.stringify({ bodyLen: candidate.body?.length ?? 0 }),
          decision: "DROP",
          reason: "invalid_candidate_shape_or_body_len",
          createdAt: now,
        });
        continue;
      }

      const nodeId = `kn_${randomUUID()}`;
      const validFrom = candidate.validFrom ?? now;
      const bodyText = candidate.body.trim();
      const embedding = await this.deps.embedder.embedPassage(
        `${candidate.title.trim()}\n${candidate.summary.trim()}\n${bodyText}`,
      );

      this.deps.store.runInTransaction(() => {
        const blob = this.deps.store.putContentBlob(bodyText, now);
        this.deps.store.insertKnowledgeNode({
          id: nodeId,
          kind: candidate.kind,
          state: "draft",
          title: candidate.title.trim(),
          summary: candidate.summary.trim(),
          blobId: blob.blobId,
          embedding,
          hitCount: 0,
          validFrom,
          validTo: null,
          createdAt: now,
          updatedAt: now,
          sourceTrigger: trigger,
        });
        this.deps.store.insertEdge({
          id: `ke_${randomUUID()}`,
          srcId: nodeId,
          dstId: rawFactId,
          edgeType: "DERIVED_FROM",
          dstKind: "raw_fact",
          createdAt: now,
          metadataJson: "{}",
        });
        this.deps.store.addNodeHook(nodeId, hookId, "produced", now);
      });
      createdNodeIds.push(nodeId);

      const gate2Out = await runGate2ForCandidate(
        {
          store: this.deps.store,
          embedder: this.deps.embedder,
          decisionEngine: this.deps.decisionEngine,
          reviewer: this.deps.reviewer,
        },
        {
          candidateId: nodeId,
          sessionId: turn.sessionId,
          hookId,
          gate1,
          trigger,
          now,
        },
      );
      duplicateNodeIds.push(...gate2Out.duplicateNodeIds);
      promotedNodeIds.push(...gate2Out.promotedNodeIds);
      blockedFactMutations.push(...gate2Out.blockedFactMutations);
      arbitrationIds.push(...gate2Out.arbitrationIds);
      rejectedEdges += gate2Out.rejectedEdges;
    }

    return {
      sessionId: turn.sessionId,
      trigger,
      gate1Decision: gate1,
      rawFactId,
      createdNodeIds,
      duplicateNodeIds,
      promotedNodeIds,
      blockedFactMutations,
      arbitrationIds,
      rejectedEdges,
    };
  }

  private async evaluateGate1(
    sessionId: string,
    rawText: string,
    inputHash: string,
    trigger: TriggerSource,
    now: number,
  ): Promise<Gate1Decision> {
    try {
      const scoreResult = await this.deps.decisionEngine.score({
        state: { rawText, trigger },
        dimensions: GATE1_DIMENSIONS,
      });
      if (!scoreResult.ok) {
        this.deps.store.insertGateLog({
          id: `glog_${randomUUID()}`,
          sessionId,
          stage: "gate1_score",
          inputHash,
          scoresJson: JSON.stringify(scoreResult.scores),
          decision: "DROP",
          reason: scoreResult.error ?? "score_not_ok",
          createdAt: now,
        });
        return "DROP";
      }
      const s = scoreResult.scores;
      if (
        !isValidUnitScore(s.task_relevance) ||
        !isValidUnitScore(s.novelty) ||
        !isValidUnitScore(s.reusability) ||
        !isValidUnitScore(s.storage_value) ||
        !isValidUnitScore(s.verified_resolution)
      ) {
        this.deps.store.insertGateLog({
          id: `glog_${randomUUID()}`,
          sessionId,
          stage: "gate1_score",
          inputHash,
          scoresJson: JSON.stringify(s),
          decision: "DROP",
          reason: "invalid_or_nan_scores",
          createdAt: now,
        });
        return "DROP";
      }
      const scores: Gate1Scores = {
        taskRelevance: s.task_relevance,
        novelty: s.novelty,
        reusability: s.reusability,
        storageValue: s.storage_value,
        verifiedResolution: s.verified_resolution,
      };
      const decision = routeGate1(scores, trigger);
      this.deps.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId,
        stage: "gate1_score",
        inputHash,
        scoresJson: JSON.stringify(scores),
        decision,
        reason: `trigger:${trigger}`,
        createdAt: now,
      });
      return decision;
    } catch (error) {
      this.deps.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId,
        stage: "gate1_score",
        inputHash,
        scoresJson: "{}",
        decision: "DROP",
        reason: `score_error:${error instanceof Error ? error.message : String(error)}`,
        createdAt: now,
      });
      return "DROP";
    }
  }

  private emptyResult(
    sessionId: string,
    trigger: TriggerSource,
    gate1Decision: Gate1Decision,
  ): PrecipitationResult {
    return {
      sessionId,
      trigger,
      gate1Decision,
      rawFactId: null,
      createdNodeIds: [],
      duplicateNodeIds: [],
      promotedNodeIds: [],
      blockedFactMutations: [],
      arbitrationIds: [],
      rejectedEdges: 0,
    };
  }
}
