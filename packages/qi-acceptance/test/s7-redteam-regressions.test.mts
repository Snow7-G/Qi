// P-0001, D-0001, F-0004
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DeterministicTestEmbeddingProvider,
  FastLlmDecisionEngine,
  ScriptedDecisionEngine,
  SqliteDatabase,
  calibrateThreshold,
  createFixedClock,
  type EmbeddingProvider,
} from "@qi/local-ai";
import { DeterministicRuleConsolidator, QiMemoryService } from "@qi/memory";
import {
  QiKnowledgeService,
  ScriptedKnowledgeExtractor,
  ScriptedKnowledgeReviewer,
  matchesDissatisfactionPreFilter,
} from "@qi/knowledge";
import { buildKnowledgeBody, formatMetricsLine } from "../dist/index.js";

describe("S7: Codex Red-Team Regression Suite", () => {
  it("guards SQLite failed COMMIT recovery, strict DecisionEngine JSON/confidence, and collapsed embedder calibration", async () => {
    const db = new SqliteDatabase(":memory:");
    db.exec("CREATE TABLE p (id TEXT PRIMARY KEY); CREATE TABLE c (id TEXT PRIMARY KEY, pid TEXT REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);");
    assert.throws(() => {
      db.runInTransaction(() => {
        db.prepare("INSERT INTO c (id, pid) VALUES (?, ?)").run("c1", "missing_parent");
      });
    });
    const okAfterFail = db.runInTransaction(() => {
      db.prepare("INSERT INTO p (id) VALUES (?)").run("p1");
      return true;
    });
    assert.equal(okAfterFail, true);
    db.close();

    const proseEngine = new FastLlmDecisionEngine({
      async complete() {
        return 'Sure, here you go: {"choice":"promote_candidate"}';
      },
    });
    const proseRes = await proseEngine.choice({
      state: {},
      instruction: "decide",
      options: ["promote_candidate", "reject_local_trivia"] as const,
    });
    assert.equal(proseRes.ok, false);

    const noConfidenceEngine = new FastLlmDecisionEngine({
      async complete() {
        return '{"choice":"promote_candidate"}';
      },
    });
    const noConfRes = await noConfidenceEngine.choice({
      state: {},
      instruction: "decide",
      options: ["promote_candidate", "reject_local_trivia"] as const,
    });
    assert.equal(noConfRes.ok, false);

    const collapsedVec = new Float32Array(16);
    collapsedVec[0] = 1;
    const collapsedEmbedder: EmbeddingProvider = {
      modelId: "collapsed-v1",
      dim: 16,
      async embedQuery() { return collapsedVec; },
      async embedPassage() { return collapsedVec; },
      async embedPassages(texts) { return texts.map(() => collapsedVec); },
    };
    const cal = await calibrateThreshold(collapsedEmbedder);
    assert.equal(cal.separable, false);
    assert.ok(cal.recommendedThreshold > 1.0);

    assert.equal(matchesDissatisfactionPreFilter("Correction: the port is 5432"), true);
  });

  it("enforces session-scoped leaf access, subgraph-only neighbors, saved SUPERSEDES validFrom, rollback restoration, concurrent mount bound, and transient extract retry", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ modelId: "s7-v1", dim: 128 });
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
      onChoice: () => ({ choice: "promote_candidate", confidence: 0.95 }),
    });

    let failOnce = true;
    let phase: "seedA" | "seedB" | "supersedeA" = "seedA";
    let nodeAId = "";
    let nodeBId = "";

    const extractor = new ScriptedKnowledgeExtractor(() => {
      if (failOnce) {
        failOnce = false;
        throw new Error("transient network error");
      }
      if (phase === "seedA") {
        return [
          {
            kind: "fact",
            title: "Service port contract",
            summary: "Primary gateway listens on port 8443.",
            body: buildKnowledgeBody("Service port contract", "primary gateway listens on port 8443 with mutual TLS"),
            validFrom: 100,
          },
        ];
      }
      if (phase === "seedB") {
        return [
          {
            kind: "fact",
            title: "Unhooked companion secret",
            summary: "Companion secret note linked via COMPLEMENTS.",
            body: buildKnowledgeBody("Unhooked companion", "companion secret note that must never leak across subgraph boundaries"),
            validFrom: 105,
          },
        ];
      }
      return [
        {
          kind: "fact",
          title: "Service port contract updated",
          summary: "Primary gateway migrated to port 9443.",
          body: buildKnowledgeBody("Service port contract", "primary gateway migrated to port 9443 by explicit correction"),
          validFrom: 90,
        },
      ];
    });

    const reviewer = new ScriptedKnowledgeReviewer(() => {
      if (phase === "seedB") {
        return { relations: [{ relation: "COMPLEMENTS", targetNodeId: nodeAId }] };
      }
      if (phase === "supersedeA") {
        return {
          validFrom: 110,
          relations: [{ relation: "SUPERSEDES", targetNodeId: nodeAId }],
        };
      }
      return { relations: [{ relation: "NONE" }] };
    });

    const service = new QiKnowledgeService({ embedder, decisionEngine, extractor, reviewer, clock });
    const turnA = {
      sessionId: "s-a",
      turnRef: "t1",
      userText: "Primary gateway listens on port 8443 with mutual TLS.",
      assistantText: "Confirmed port 8443.",
    };
    const transientFail = await service.precipitateDirect(turnA, "human_approval");
    assert.equal(transientFail.rawFactId, null);

    const retryOk = await service.precipitateDirect(turnA, "human_approval");
    assert.equal(retryOk.promotedNodeIds.length, 1);
    nodeAId = retryOk.promotedNodeIds[0]!;

    assert.throws(() => {
      service.store.updateKnowledgeNodeContent({
        id: nodeAId,
        title: "tampered",
        summary: "tampered",
        blobId: service.store.getKnowledgeNode(nodeAId)!.blobId,
        embedding: service.store.getKnowledgeNode(nodeAId)!.embedding,
        updatedAt: clock.now(),
      });
    });

    phase = "seedB";
    const resB = await service.precipitateDirect(
      {
        sessionId: "s-b",
        turnRef: "t1",
        userText: "Companion secret note linked to service port contract.",
        assistantText: "Saved in session B.",
      },
      "human_approval",
    );
    nodeBId = resB.promotedNodeIds[0]!;

    service.store.addNodeHook(nodeAId, "session:s-only-a", "recalled", clock.now());
    const isolatedRead = await service.retrieveFromSubgraph("s-only-a", "Primary gateway listens on port 8443");
    assert.equal(isolatedRead.neighborNodeIds.includes(nodeBId), false);
    assert.equal(service.getLeafContent(nodeBId, "s-only-a").found, false);
    assert.equal(service.getLeafContent(resB.rawFactId!, "s-only-a").found, false);
    assert.equal(service.getLeafContent(nodeAId, "s-only-a").found, true);

    phase = "supersedeA";
    const supRes = await service.precipitateDirect(
      {
        sessionId: "s-c",
        turnRef: "t1",
        userText: "Correction: primary gateway migrated to port 9443.",
        assistantText: "Updated to 9443.",
      },
      "explicit_user_correction",
    );
    const successorId = supRes.promotedNodeIds[0]!;
    assert.equal(service.store.getKnowledgeNode(successorId)?.validFrom, 110);
    assert.equal(service.store.getKnowledgeNode(nodeAId)?.state, "superseded");

    service.rollbackSession("s-c");
    assert.equal(service.store.getKnowledgeNode(successorId)?.state, "collapsed");
    assert.equal(service.store.getKnowledgeNode(nodeAId)?.state, "validated");
    assert.equal(service.store.getKnowledgeNode(nodeAId)?.validTo, null);

    service.resetGlobalScanCount();
    await Promise.all([
      service.mountSessionSubgraph("s-concurrent", "completely unmatched topic alpha beta gamma"),
      service.mountSessionSubgraph("s-concurrent", "completely unmatched topic delta epsilon zeta"),
      service.mountSessionSubgraph("s-concurrent", "completely unmatched topic eta theta iota"),
    ]);
    assert.ok(service.getGlobalScanCount() <= 2);

    const mem = new QiMemoryService({
      dbPath: ":memory:",
      embedder: {
        modelId: "fail-v1",
        dim: 16,
        async embedQuery() { throw new Error("boom"); },
        async embedPassage() { throw new Error("boom"); },
        async embedPassages() { throw new Error("boom"); },
      },
      consolidator: new DeterministicRuleConsolidator(),
      clock,
    });
    let unhandled = 0;
    const onUnhandled = () => { unhandled += 1; };
    process.on("unhandledRejection", onUnhandled);
    try {
      await assert.rejects(() =>
        mem.ingestTurns("s-err", [{ turnIndex: 1, role: "user", content: "trigger embedding failure" }]),
      );
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(unhandled, 0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await mem.close();
      await service.close();
    }

    console.log(
      formatMetricsLine({
        suite: "S7",
        metrics: {
          failedCommitRecovered: true,
          collapsedCalibrationFailClosed: true,
          subgraphLeafIsolationOk: true,
          rollbackRestoredSupersededFact: true,
          concurrentMountScansBounded: service.getGlobalScanCount() <= 2,
          unhandledRejections: unhandled,
        },
      }),
    );
  });
});
