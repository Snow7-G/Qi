// P-0001, D-0001, F-0003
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
  createQiKnowledgeExtension,
} from "../dist/index.js";

function makeBody(topic: string, detail: string): string {
  return `Topic: ${topic}. Verified reusable guidance: ${detail}. Always confirm configuration against production constraints, preserve idempotency across retries, verify timeout boundaries before rollout, and validate observability metrics after applying this pattern in cross-session workflows.`;
}

describe("@qi/knowledge core invariants", () => {
  it("enforces echo-chamber immunity and promotes only after 3 independent produced sessions", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ dim: 128 });
    const decisionEngine = new ScriptedDecisionEngine({
      onScore: () => ({
        scores: {
          task_relevance: 0.72,
          novelty: 0.7,
          reusability: 0.7,
          storage_value: 0.7,
          verified_resolution: 0.7,
        },
      }),
      onChoice: () => ({ choice: "promote_candidate", confidence: 0.9 }),
    });
    const body = makeBody("PostgreSQL pool", "keep max connections at 20 and idleTimeoutMillis at 30000");
    const extractor = new ScriptedKnowledgeExtractor(() => [
      {
        kind: "experience",
        title: "PostgreSQL connection pool tuning",
        summary: "Use max=20 and idleTimeoutMillis=30000 for Node services.",
        body,
      },
    ]);
    const reviewer = new ScriptedKnowledgeReviewer(({ existingCandidates }) => {
      if (existingCandidates.length > 0 && existingCandidates[0]!.similarity > 0.75) {
        return {
          relations: [{ relation: "DUPLICATE", targetNodeId: existingCandidates[0]!.id }],
        };
      }
      return { relations: [{ relation: "NONE" }] };
    });

    const service = new QiKnowledgeService({
      embedder,
      decisionEngine,
      extractor,
      reviewer,
      clock,
    });

    const r1 = await service.precipitateDirect(
      {
        sessionId: "s1",
        turnRef: "t1",
        userText: "We tuned PostgreSQL connection pool to max 20 and fixed exhaustion.",
        assistantText: "Confirmed stable latency under load with max=20 and idleTimeoutMillis=30000.",
      },
      "dreaming",
    );
    assert.equal(r1.gate1Decision, "PASS_OBSERVE");
    assert.equal(r1.createdNodeIds.length, 1);
    assert.equal(r1.promotedNodeIds.length, 0);
    const rootNodeId = r1.createdNodeIds[0]!;
    assert.equal(service.store.getKnowledgeNode(rootNodeId)?.state, "draft");

    clock.advance(1000);
    service.store.addNodeHook(rootNodeId, "session:s-echo-1", "recalled", clock.now());
    service.store.addNodeHook(rootNodeId, "session:s-echo-2", "recalled", clock.now());
    clock.advance(1000);

    await service.precipitateDirect(
      {
        sessionId: "s-echo-1",
        turnRef: "t1",
        userText: "Echoing PostgreSQL connection pool max 20 and idleTimeoutMillis 30000.",
        assistantText: "Confirmed again in echoed session one.",
      },
      "dreaming",
    );
    await service.precipitateDirect(
      {
        sessionId: "s-echo-2",
        turnRef: "t1",
        userText: "Echoing PostgreSQL connection pool max 20 and idleTimeoutMillis 30000.",
        assistantText: "Confirmed again in echoed session two.",
      },
      "dreaming",
    );
    assert.equal(service.store.countIndependentProducedSessions(rootNodeId), 1);
    assert.equal(service.store.getKnowledgeNode(rootNodeId)?.state, "draft");

    clock.advance(1000);
    await service.precipitateDirect(
      {
        sessionId: "s2",
        turnRef: "t1",
        userText: "Independently verified PostgreSQL pool max=20 prevented exhaustion.",
        assistantText: "Recorded independent production confirmation two.",
      },
      "dreaming",
    );
    assert.equal(service.store.countIndependentProducedSessions(rootNodeId), 2);
    assert.equal(service.store.getKnowledgeNode(rootNodeId)?.state, "draft");

    clock.advance(1000);
    const r3 = await service.precipitateDirect(
      {
        sessionId: "s3",
        turnRef: "t1",
        userText: "Third independent service verified PostgreSQL pool max=20.",
        assistantText: "Recorded independent production confirmation three.",
      },
      "dreaming",
    );
    assert.equal(service.store.countIndependentProducedSessions(rootNodeId), 3);
    assert.equal(r3.promotedNodeIds.includes(rootNodeId), true);
    assert.equal(service.store.getKnowledgeNode(rootNodeId)?.state, "validated");

    const rollbackOne = service.rollbackSession("s3");
    assert.equal(rollbackOne.preservedNodeIds.includes(rootNodeId), true);
    assert.equal(service.store.getKnowledgeNode(rootNodeId)?.state, "validated");

    await service.close();
  });

  it("blocks model SUPERSEDES on fact nodes, queues arbitration, and allows explicit user correction", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ dim: 128 });
    const decisionEngine = new ScriptedDecisionEngine({
      onScore: () => ({
        scores: {
          task_relevance: 0.92,
          novelty: 0.9,
          reusability: 0.9,
          storage_value: 0.9,
          verified_resolution: 0.95,
        },
      }),
      onChoice: ({ options }) => ({
        choice: options.includes("explicit_dissatisfaction_or_correction")
          ? "explicit_dissatisfaction_or_correction"
          : "promote_candidate",
        confidence: 0.95,
      }),
    });

    let callNum = 0;
    const extractor = new ScriptedKnowledgeExtractor(() => {
      callNum += 1;
      if (callNum === 1) {
        return [
          {
            kind: "fact",
            title: "Production API region",
            summary: "Primary API deploys to ap-northeast-1.",
            body: makeBody("Production API region", "always deploy primary API cluster to ap-northeast-1 with strict TLS"),
          },
        ];
      }
      if (callNum === 2) {
        return [
          {
            kind: "fact",
            title: "Production API region",
            summary: "Model guessed eu-west-1 instead of ap-northeast-1.",
            body: makeBody("Production API region", "model speculated eu-west-1 might replace ap-northeast-1"),
          },
        ];
      }
      return [
        {
          kind: "fact",
          title: "Production API region",
          summary: "User migrated primary API to us-west-2.",
          body: makeBody("Production API region", "user explicitly migrated primary API deployment target to us-west-2"),
        },
      ];
    });

    let factId = "";
    const reviewer = new ScriptedKnowledgeReviewer(({ existingCandidates }) => {
      if (existingCandidates.length === 0) return { relations: [{ relation: "NONE" }] };
      return {
        relations: [
          { relation: "SUPERSEDES", targetNodeId: factId },
          { relation: "COMPLEMENTS", targetNodeId: "kn_hallucinated_uuid" },
        ],
      };
    });

    const service = new QiKnowledgeService({
      embedder,
      decisionEngine,
      extractor,
      reviewer,
      clock,
      dreamEveryNTurns: 5,
    });

    const first = await service.precipitateDirect(
      {
        sessionId: "s1",
        turnRef: "t1",
        userText: "Our production API region is ap-northeast-1.",
        assistantText: "Noted production API region ap-northeast-1.",
      },
      "human_approval",
    );
    factId = first.promotedNodeIds[0]!;
    assert.equal(service.store.getKnowledgeNode(factId)?.state, "validated");

    clock.advance(5000);
    const blocked = await service.precipitateDirect(
      {
        sessionId: "s2",
        turnRef: "t1",
        userText: "Maybe the production API region is eu-west-1 now.",
        assistantText: "Checking region configuration.",
      },
      "dreaming",
    );
    assert.equal(blocked.blockedFactMutations.includes(factId), true);
    assert.equal(blocked.arbitrationIds.length, 1);
    assert.equal(blocked.rejectedEdges, 1);
    assert.equal(service.store.getKnowledgeNode(factId)?.state, "validated");

    await service.mountSessionSubgraph("s-read", "production API region deployment");
    const readWithConflict = await service.retrieveFromSubgraph("s-read", "production API region deployment");
    assert.equal(readWithConflict.conflictAlerts.length, 1);
    assert.match(readWithConflict.markdown, /知识冲突警示/);
    assert.match(readWithConflict.markdown, /\[事实\]/);

    clock.advance(5000);
    const trig = await service.onTurnSettled({
      sessionId: "s3",
      turnRef: "t1",
      userText: "不对，我说过生产 API 区域已经迁移到 us-west-2 了！",
      assistantText: "收到，已更新生产 API 区域为 us-west-2。",
    });
    assert.equal(trig.immediateTriggered, true);
    assert.equal(service.store.getKnowledgeNode(factId)?.state, "superseded");

    const leaf = service.getLeafContent(factId);
    assert.equal(leaf.found, true);
    assert.match(leaf.content ?? "", /ap-northeast-1/);

    await service.close();
  });

  it("enforces subgraph-only reads, bounded empty-subgraph retry, and read-only extension tool", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ dim: 128 });
    const decisionEngine = new ScriptedDecisionEngine({
      onScore: () => ({
        scores: {
          task_relevance: 0.9,
          novelty: 0.9,
          reusability: 0.9,
          storage_value: 0.9,
          verified_resolution: 0.95,
        },
      }),
      onChoice: () => ({ choice: "promote_candidate", confidence: 0.9 }),
    });
    const extractor = new ScriptedKnowledgeExtractor(() => [
      {
        kind: "experience",
        title: "Electron SQLite WAL checkpoint",
        summary: "Run WAL checkpoint before graceful shutdown.",
        body: makeBody("Electron SQLite WAL", "close node:sqlite databases cleanly after flushing queued background jobs"),
      },
    ]);
    const reviewer = new ScriptedKnowledgeReviewer(() => ({ relations: [{ relation: "NONE" }] }));
    const service = new QiKnowledgeService({ embedder, decisionEngine, extractor, reviewer, clock });

    await service.precipitateDirect(
      {
        sessionId: "s-seed",
        turnRef: "t1",
        userText: "Always checkpoint SQLite WAL before Electron quit.",
        assistantText: "Done, flushed and closed cleanly.",
      },
      "human_approval",
    );

    const unhookedRead = await service.retrieveFromSubgraph("s-fresh", "Electron SQLite WAL checkpoint");
    assert.equal(unhookedRead.matchedNodeIds.length, 0);
    assert.equal(unhookedRead.markdown, "");

    service.resetGlobalScanCount();
    const m1 = await service.mountSessionSubgraph("s-fresh", "hi");
    assert.equal(m1.performed, false);
    assert.equal(m1.attachedNodeIds.length, 0);
    assert.equal(m1.initMountState, "unmounted");

    const m2 = await service.mountSessionSubgraph("s-fresh", "ok");
    assert.equal(m2.performed, false);
    assert.equal(service.getGlobalScanCount(), 0);

    const m3 = await service.mountSessionSubgraph("s-fresh", "Electron SQLite WAL checkpoint");
    assert.equal(m3.performed, true);
    assert.equal(m3.attachedNodeIds.length, 1);
    assert.equal(m3.initMountState, "mounted");
    assert.equal(service.getGlobalScanCount(), 1);

    const hookedRead = await service.retrieveFromSubgraph("s-fresh", "Electron SQLite WAL checkpoint");
    assert.equal(hookedRead.matchedNodeIds.length, 1);
    assert.match(hookedRead.markdown, /\[经验\]/);

    const registeredTools: string[] = [];
    const ext = createQiKnowledgeExtension(service);
    ext({
      registerTool: (tool: { name: string }) => registeredTools.push(tool.name),
      on: () => undefined,
    } as never);
    assert.deepEqual(registeredTools, ["get_leaf_content"]);

    await service.close();
  });
});
