// P-0001, D-0001, F-0004
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import { buildKnowledgeBody, formatMetricsLine, percentileMs } from "../dist/index.js";

describe("S5: Subgraph-Only Read, Empty-Subgraph Safeguard & Latency Benchmark", () => {
  it("isolates 2,000 global nodes, bounds empty-subgraph retry, makes 0 LLM calls online, and beats p95 latency targets", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ modelId: "s5-v1", dim: 384 });

    let extractorCalls = 0;
    let reviewerCalls = 0;
    const decisionEngine = new ScriptedDecisionEngine();
    const extractor = new ScriptedKnowledgeExtractor(() => {
      extractorCalls += 1;
      return [];
    });
    const reviewer = new ScriptedKnowledgeReviewer(() => {
      reviewerCalls += 1;
      return { relations: [{ relation: "NONE" }] };
    });

    const service = new QiKnowledgeService({
      embedder,
      decisionEngine,
      extractor,
      reviewer,
      clock,
    });
    await service.ensureVectorSpaceLocked();

    const now = clock.now();
    const totalGlobalNodes = 2000;
    const targetSubgraphIds: string[] = [];

    const texts: string[] = [];
    for (let i = 0; i < totalGlobalNodes; i += 1) {
      const topic =
        i < 20
          ? `kubernetes ingress grpc retry policy variant_${i}`
          : `global domain topic_${i} module_${i % 97} subsystem_${i % 31}`;
      texts.push(topic);
    }
    const vecs = await embedder.embedPassages(texts);

    service.store.runInTransaction(() => {
      for (let i = 0; i < totalGlobalNodes; i += 1) {
        const id = `kn_${randomUUID()}`;
        const body = buildKnowledgeBody(texts[i]!, `verified pattern ${i}`);
        const blob = service.store.putContentBlob(body, now);
        service.store.insertKnowledgeNode({
          id,
          kind: i % 3 === 0 ? "fact" : "experience",
          state: "validated",
          title: texts[i]!,
          summary: `Summary for ${texts[i]!}`,
          blobId: blob.blobId,
          embedding: vecs[i]!,
          hitCount: i % 5,
          validFrom: now - 10_000,
          validTo: null,
          createdAt: now - 10_000,
          updatedAt: now - 10_000,
          sourceTrigger: "human_approval",
        });
        service.store.addNodeHook(id, "session:global-seed", "produced", now);
        if (i < 20) {
          targetSubgraphIds.push(id);
          service.store.addNodeHook(id, "session:bench-session", "recalled", now);
        }
      }
    });

    const unhooked = await service.retrieveFromSubgraph("session-empty", "kubernetes ingress grpc retry policy");
    assert.equal(unhooked.matchedNodeIds.length, 0);
    assert.equal(unhooked.scannedCount, 0);

    service.resetGlobalScanCount();
    const g1 = await service.mountSessionSubgraph("session-retry", "hi");
    assert.equal(g1.performed, false);
    assert.equal(g1.attachedNodeIds.length, 0);
    const g2 = await service.mountSessionSubgraph("session-retry", "hello");
    const g3 = await service.mountSessionSubgraph("session-retry", "ok");
    const g4 = await service.mountSessionSubgraph("session-retry", "谢谢");
    assert.equal(g2.performed, false);
    assert.equal(g3.performed, false);
    assert.equal(g4.performed, false);
    assert.equal(service.getGlobalScanCount(), 0);

    const g5 = await service.mountSessionSubgraph("session-retry", "kubernetes ingress grpc retry policy");
    assert.equal(g5.performed, true);
    assert.ok(g5.attachedNodeIds.length > 0);
    assert.equal(g5.initMountState, "mounted");
    assert.equal(service.getGlobalScanCount(), 1);

    const g6 = await service.mountSessionSubgraph("session-retry", "another substantive query");
    assert.equal(g6.performed, false);
    assert.equal(service.getGlobalScanCount(), 1);

    const decisionBefore = decisionEngine.callCount;
    const cosineSamples: number[] = [];
    const totalSamples: number[] = [];
    for (let run = 0; run < 25; run += 1) {
      const res = await service.retrieveFromSubgraph(
        "bench-session",
        `kubernetes ingress grpc retry policy variant_${run % 10}`,
      );
      assert.ok(res.matchedNodeIds.length > 0);
      for (const matchedId of res.matchedNodeIds) {
        assert.equal(targetSubgraphIds.includes(matchedId), true);
      }
      cosineSamples.push(res.cosineMs);
      totalSamples.push(res.totalMs);
    }

    assert.equal(decisionEngine.callCount, decisionBefore);
    assert.equal(extractorCalls, 0);
    assert.equal(reviewerCalls, 0);

    const p95Cosine = percentileMs(cosineSamples, 0.95);
    const p95Total = percentileMs(totalSamples, 0.95);
    assert.ok(p95Cosine < 20, `p95 cosine ${p95Cosine}ms exceeded 20ms`);
    assert.ok(p95Total < 300, `p95 total ${p95Total}ms exceeded 300ms`);

    console.log(
      formatMetricsLine({
        suite: "S5",
        metrics: {
          globalNodes: totalGlobalNodes,
          unhookedLeaks: unhooked.matchedNodeIds.length,
          globalScansAcrossChitchatAndRetry: service.getGlobalScanCount(),
          onlineLlmCalls: extractorCalls + reviewerCalls,
          onlineDecisionCalls: decisionEngine.callCount - decisionBefore,
          p95CosineMs: p95Cosine,
          p95FullReadMs: p95Total,
        },
      }),
    );

    await service.close();
  });
});
