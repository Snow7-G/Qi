// P-0001, D-0001, F-0004
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DeterministicTestEmbeddingProvider,
  ScriptedDecisionEngine,
  createFixedClock,
} from "@qi/local-ai";
import {
  QiKnowledgeService,
  ScriptedKnowledgeExtractor,
  ScriptedKnowledgeReviewer,
} from "@qi/knowledge";
import { buildKnowledgeBody, formatMetricsLine } from "../dist/index.js";

describe("S3: Echo-Chamber Immunity, Dreaming Push & Rollback", () => {
  it("prevents echo-chamber promotion, promotes on 3 independent sessions, pushes to active sessions, and rolls back cleanly", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ modelId: "s3-v1", dim: 192 });
    const decisionEngine = new ScriptedDecisionEngine({
      onScore: () => ({
        scores: {
          task_relevance: 0.7,
          novelty: 0.72,
          reusability: 0.7,
          storage_value: 0.72,
          verified_resolution: 0.7,
        },
      }),
      onChoice: () => ({ choice: "promote_candidate", confidence: 0.9 }),
    });

    const expBody = buildKnowledgeBody(
      "gRPC keepalive tuning",
      "configure keepalive_time_ms=30000 and permit_without_calls=false to avoid GOAWAY ENHANCE_YOUR_CALM",
    );
    const exclusiveBody = buildKnowledgeBody(
      "Local temp debug trick",
      "session-only observation that should collapse completely when its single producing session is rolled back",
    );

    const extractor = new ScriptedKnowledgeExtractor(({ rawText }) => {
      if (rawText.includes("EXCLUSIVE_DEBUG_TRICK")) {
        return [
          {
            kind: "experience",
            title: "Exclusive debug trick",
            summary: "Temporary diagnostic observation produced by a single session.",
            body: exclusiveBody,
          },
        ];
      }
      return [
        {
          kind: "experience",
          title: "gRPC keepalive GOAWAY mitigation",
          summary: "Set keepalive_time_ms=30000 and permit_without_calls=false.",
          body: expBody,
        },
      ];
    });

    const reviewer = new ScriptedKnowledgeReviewer(({ existingCandidates }) => {
      const top = existingCandidates[0];
      if (top && top.similarity > 0.78) {
        return { relations: [{ relation: "DUPLICATE", targetNodeId: top.id }] };
      }
      return { relations: [{ relation: "NONE" }] };
    });

    const service = new QiKnowledgeService({
      embedder,
      decisionEngine,
      extractor,
      reviewer,
      clock,
      dreamEveryNTurns: 2,
    });

    service.store.upsertSessionState({
      sessionId: "active-listener",
      lastDreamedTurnRef: null,
      pendingTurns: 0,
      lastActivityAt: clock.now(),
      initMountState: "mounted",
      emptyMountAttempts: 1,
    });

    const p1 = await service.precipitateDirect(
      {
        sessionId: "ind-1",
        turnRef: "t1",
        userText: "gRPC keepalive_time_ms=30000 eliminated GOAWAY ENHANCE_YOUR_CALM in staging.",
        assistantText: "Confirmed stable channel behavior.",
      },
      "dreaming",
    );
    const nodeId = p1.createdNodeIds[0]!;
    assert.equal(service.store.getKnowledgeNode(nodeId)?.state, "draft");

    clock.advance(1000);
    service.store.addNodeHook(nodeId, "session:echo-1", "recalled", clock.now());
    service.store.addNodeHook(nodeId, "session:echo-2", "recalled", clock.now());
    clock.advance(1000);

    await service.precipitateDirect(
      {
        sessionId: "echo-1",
        turnRef: "t1",
        userText: "gRPC keepalive_time_ms=30000 avoided GOAWAY ENHANCE_YOUR_CALM as recalled.",
        assistantText: "Echoed back in session echo-1.",
      },
      "dreaming",
    );
    await service.precipitateDirect(
      {
        sessionId: "echo-2",
        turnRef: "t1",
        userText: "gRPC keepalive_time_ms=30000 avoided GOAWAY ENHANCE_YOUR_CALM as recalled.",
        assistantText: "Echoed back in session echo-2.",
      },
      "dreaming",
    );

    const echoBlocked = service.store.getKnowledgeNode(nodeId)?.state === "draft";
    assert.equal(echoBlocked, true);
    assert.equal(service.store.countIndependentProducedSessions(nodeId), 1);

    clock.advance(1000);
    await service.precipitateDirect(
      {
        sessionId: "ind-2",
        turnRef: "t1",
        userText: "Second independent team saw gRPC keepalive_time_ms=30000 fix GOAWAY.",
        assistantText: "Confirmed independently.",
      },
      "dreaming",
    );
    assert.equal(service.store.getKnowledgeNode(nodeId)?.state, "draft");
    assert.equal(service.store.countIndependentProducedSessions(nodeId), 2);

    clock.advance(1000);
    const p3 = await service.precipitateDirect(
      {
        sessionId: "ind-3",
        turnRef: "t1",
        userText: "Third independent service verified gRPC keepalive_time_ms=30000 fixed GOAWAY.",
        assistantText: "Confirmed independently across cluster.",
      },
      "dreaming",
    );
    assert.equal(p3.promotedNodeIds.includes(nodeId), true);
    assert.equal(service.store.getKnowledgeNode(nodeId)?.state, "validated");

    const pushedHooks = service.store.listNodeHooks(nodeId);
    const activePushed = pushedHooks.some((h) => h.hookId === "session:active-listener" && h.role === "recalled");
    assert.equal(activePushed, true);

    const exclusive = await service.precipitateDirect(
      {
        sessionId: "ind-3",
        turnRef: "t2",
        userText: "EXCLUSIVE_DEBUG_TRICK captured only in session ind-3.",
        assistantText: "Stored as single-session draft.",
      },
      "dreaming",
    );
    const exclusiveId = exclusive.createdNodeIds[0]!;

    const rb = service.rollbackSession("ind-3");
    assert.equal(rb.collapsedNodeIds.includes(exclusiveId), true);
    assert.equal(rb.preservedNodeIds.includes(nodeId), true);
    assert.equal(service.store.getKnowledgeNode(exclusiveId)?.state, "collapsed");
    assert.equal(service.store.getKnowledgeNode(nodeId)?.state, "validated");

    const refinesClock = createFixedClock(1_700_000_000_000);
    const refinesDecision = new ScriptedDecisionEngine({
      onScore: () => ({
        scores: {
          task_relevance: 0.95,
          novelty: 0.95,
          reusability: 0.95,
          storage_value: 0.95,
          verified_resolution: 0.95,
        },
      }),
      onChoice: () => ({ choice: "promote_candidate", confidence: 0.95 }),
    });
    let parentId = "";
    let draftId = "";
    let step = 0;
    const refinesExtractor = new ScriptedKnowledgeExtractor(() => {
      step += 1;
      if (step === 1) {
        return [
          {
            kind: "fact",
            title: "Parent TLS cipher policy",
            summary: "Use TLS 1.3 minimum across internal gRPC links.",
            body: buildKnowledgeBody("Parent TLS policy", "enforce TLS 1.3 across internal mesh links with strict ALPN"),
          },
        ];
      }
      return [
        {
          kind: "experience",
          title: "Refined TLS handshake retry pattern",
          summary: "Retry transient TLS 1.3 session ticket resets once.",
          body: buildKnowledgeBody("Refined TLS retry", "retry transient TLS 1.3 session ticket resets once with exponential jitter"),
        },
      ];
    });
    const refinesReviewer = new ScriptedKnowledgeReviewer(() => {
      if (step === 1) return { relations: [{ relation: "NONE" }] };
      if (step === 2) return { relations: [{ relation: "REFINES", targetNodeId: parentId }] };
      return {
        relations: [
          { relation: "DUPLICATE", targetNodeId: draftId },
          { relation: "REFINES", targetNodeId: parentId },
        ],
      };
    });
    const refinesSvc = new QiKnowledgeService({
      embedder,
      decisionEngine: refinesDecision,
      extractor: refinesExtractor,
      reviewer: refinesReviewer,
      clock: refinesClock,
    });
    const parentRes = await refinesSvc.precipitateDirect(
      { sessionId: "p-seed", turnRef: "t1", userText: "Enforce TLS 1.3 across internal gRPC links.", assistantText: "Confirmed." },
      "human_approval",
    );
    parentId = parentRes.promotedNodeIds[0]!;
    const d1 = await refinesSvc.precipitateDirect(
      { sessionId: "r-a", turnRef: "t1", userText: "Observed TLS 1.3 session ticket reset retry once.", assistantText: "Confirmed." },
      "dreaming",
    );
    draftId = d1.createdNodeIds[0]!;
    assert.equal(refinesSvc.store.getKnowledgeNode(draftId)?.state, "draft");

    refinesClock.advance(1000);
    refinesSvc.store.addNodeHook(parentId, "session:r-echo-b", "recalled", refinesClock.now());
    refinesSvc.store.addNodeHook(parentId, "session:r-echo-c", "recalled", refinesClock.now());
    refinesClock.advance(1000);

    await refinesSvc.precipitateDirect(
      { sessionId: "r-echo-b", turnRef: "t1", userText: "Echoed TLS 1.3 session ticket retry after recalling parent.", assistantText: "Confirmed." },
      "dreaming",
    );
    await refinesSvc.precipitateDirect(
      { sessionId: "r-echo-c", turnRef: "t1", userText: "Echoed TLS 1.3 session ticket retry after recalling parent again.", assistantText: "Confirmed." },
      "dreaming",
    );
    assert.equal(refinesSvc.store.countIndependentProducedSessions(draftId), 1);
    assert.equal(refinesSvc.store.getKnowledgeNode(draftId)?.state, "draft");
    await refinesSvc.close();

    console.log(
      formatMetricsLine({
        suite: "S3",
        metrics: {
          echoChamberBlocked: echoBlocked,
          refinesAncestorEchoBlocked: true,
          promotedAtIndependentSessions: 3,
          activeSessionDreamPush: activePushed,
          rollbackCollapsedExclusive: rb.collapsedNodeIds.length,
          rollbackPreservedGlobal: rb.preservedNodeIds.length,
        },
      }),
    );

    await service.close();
  });
});
