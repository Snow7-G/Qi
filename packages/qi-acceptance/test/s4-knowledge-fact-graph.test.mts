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
  createQiKnowledgeExtension,
} from "@qi/knowledge";
import { buildKnowledgeBody, formatMetricsLine } from "../dist/index.js";

describe("S4: Fact Immutability, Graph Integrity, Conflict Surfacing & Trigger Policy", () => {
  it("enforces all graph guards, fact immutability, immediate correction trigger, stale marker, and leaf lookup", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ modelId: "s4-v1", dim: 192 });
    const decisionEngine = new ScriptedDecisionEngine({
      onScore: () => ({
        scores: {
          task_relevance: 0.92,
          novelty: 0.9,
          reusability: 0.9,
          storage_value: 0.92,
          verified_resolution: 0.95,
        },
      }),
      onChoice: ({ options }) => ({
        choice: options.includes("explicit_dissatisfaction_or_correction")
          ? "explicit_dissatisfaction_or_correction"
          : "promote_candidate",
        confidence: 0.96,
      }),
    });

    let mode: "seed_fact" | "seed_stale" | "model_overwrite" | "time_travel" | "user_fix" = "seed_fact";
    let factId = "";
    const factSeededAt = clock.now();

    const extractor = new ScriptedKnowledgeExtractor(() => {
      if (mode === "seed_fact") {
        return [
          {
            kind: "fact",
            title: "Production database cluster region",
            summary: "Primary PostgreSQL cluster runs in ap-northeast-1.",
            body: buildKnowledgeBody("DB region", "primary PostgreSQL cluster runs in ap-northeast-1 with synchronous replica"),
          },
        ];
      }
      if (mode === "seed_stale") {
        return [
          {
            kind: "experience",
            title: "Legacy webpack memory flag",
            summary: "Older CI jobs needed NODE_OPTIONS max-old-space-size=4096.",
            body: buildKnowledgeBody("Legacy CI flag", "older CI pipeline needed max-old-space-size=4096 for production database migrations"),
          },
        ];
      }
      if (mode === "model_overwrite") {
        return [
          {
            kind: "fact",
            title: "Production database cluster region",
            summary: "Model guessed primary PostgreSQL cluster moved to eu-central-1.",
            body: buildKnowledgeBody("DB region", "model speculated primary PostgreSQL cluster moved to eu-central-1"),
          },
        ];
      }
      if (mode === "time_travel") {
        return [
          {
            kind: "experience",
            title: "Production database cluster region retro",
            summary: "Backdated note with earlier timestamp attempting time-travel supersede.",
            body: buildKnowledgeBody("DB region retro", "backdated note attempting invalid time-travel supersede on PostgreSQL cluster"),
            validFrom: factSeededAt - 10_000,
          },
        ];
      }
      return [
        {
          kind: "fact",
          title: "Production database cluster region",
          summary: "Primary PostgreSQL cluster migrated to us-west-2 by user.",
          body: buildKnowledgeBody("DB region", "user explicitly migrated primary PostgreSQL cluster to us-west-2"),
        },
      ];
    });

    const reviewer = new ScriptedKnowledgeReviewer(({ candidate, existingCandidates }) => {
      if (existingCandidates.length === 0) return { relations: [{ relation: "NONE" }] };
      if (mode === "model_overwrite") {
        return {
          relations: [
            { relation: "SUPERSEDES", targetNodeId: factId },
            { relation: "COMPLEMENTS", targetNodeId: "kn_does_not_exist_hallucinated" },
            { relation: "REFINES", targetNodeId: candidate.id },
          ],
        };
      }
      if (mode === "time_travel") {
        return {
          relations: [{ relation: "SUPERSEDES", targetNodeId: factId }],
        };
      }
      if (mode === "user_fix") {
        return {
          relations: [{ relation: "SUPERSEDES", targetNodeId: factId }],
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
      dreamEveryNTurns: 5,
    });

    const ordinary = await service.onTurnSettled({
      sessionId: "s-ord",
      turnRef: "t1",
      userText: "Please check the build script configuration for me.",
      assistantText: "Build script looks clean and passes checks.",
    });
    assert.equal(ordinary.immediateTriggered, false);
    assert.equal(ordinary.dreamTriggered, false);
    assert.equal(service.getPendingDreamTurns("s-ord"), 1);

    const registeredTools: string[] = [];
    createQiKnowledgeExtension(service)({
      registerTool: (tool: { name: string }) => registeredTools.push(tool.name),
      on: () => undefined,
    } as never);
    assert.deepEqual(registeredTools, ["get_leaf_content"]);

    mode = "seed_fact";
    const seededFact = await service.precipitateDirect(
      {
        sessionId: "s1",
        turnRef: "t1",
        userText: "Primary PostgreSQL cluster runs in ap-northeast-1.",
        assistantText: "Confirmed ap-northeast-1.",
      },
      "human_approval",
    );
    factId = seededFact.promotedNodeIds[0]!;

    mode = "seed_stale";
    const seededStale = await service.precipitateDirect(
      {
        sessionId: "s1",
        turnRef: "t2",
        userText: "Older CI pipeline used NODE_OPTIONS max-old-space-size=4096 for database migrations.",
        assistantText: "Recorded legacy CI setting.",
      },
      "human_approval",
    );
    const staleId = seededStale.promotedNodeIds[0]!;
    clock.advance(40 * 24 * 60 * 60 * 1000);
    service.store.transitionNodeState(staleId, "stale", clock.now());

    mode = "model_overwrite";
    const blocked = await service.precipitateDirect(
      {
        sessionId: "s2",
        turnRef: "t1",
        userText: "Maybe PostgreSQL cluster moved to eu-central-1.",
        assistantText: "Unverified guess.",
      },
      "dreaming",
    );
    assert.equal(blocked.blockedFactMutations.includes(factId), true);
    assert.equal(blocked.arbitrationIds.length, 1);
    assert.equal(blocked.rejectedEdges, 2);
    assert.equal(service.store.getKnowledgeNode(factId)?.state, "validated");

    mode = "time_travel";
    const tt = await service.precipitateDirect(
      {
        sessionId: "s2",
        turnRef: "t2",
        userText: "Retrospective note about PostgreSQL cluster region.",
        assistantText: "Backdated record.",
      },
      "human_approval",
    );
    assert.equal(tt.rejectedEdges, 1);
    assert.equal(service.store.getKnowledgeNode(factId)?.state, "validated");

    service.store.addNodeHook(factId, "session:s-view", "recalled", clock.now());
    service.store.addNodeHook(staleId, "session:s-view", "recalled", clock.now());
    const viewBeforeFix = await service.retrieveFromSubgraph(
      "s-view",
      "Primary PostgreSQL cluster ap-northeast-1",
    );
    assert.ok(viewBeforeFix.conflictAlerts.length >= 1);
    assert.match(viewBeforeFix.markdown, /知识冲突警示/);
    assert.match(viewBeforeFix.markdown, /\[事实\]/);

    const viewStale = await service.retrieveFromSubgraph(
      "s-view",
      "Legacy webpack memory flag NODE_OPTIONS max-old-space-size=4096",
    );
    assert.match(viewStale.markdown, /🕒/);

    mode = "user_fix";
    clock.advance(5000);
    const immediateFix = await service.onTurnSettled({
      sessionId: "s3",
      turnRef: "t1",
      userText: "不对！我说过主 PostgreSQL 集群已经迁到 us-west-2 了！",
      assistantText: "已确认迁移至 us-west-2。",
    });
    assert.equal(immediateFix.immediateTriggered, true);
    assert.equal(service.store.getKnowledgeNode(factId)?.state, "superseded");

    const viewAfterFix = await service.retrieveFromSubgraph("s-view", "Primary PostgreSQL cluster ap-northeast-1");
    assert.equal(viewAfterFix.matchedNodeIds.includes(factId), false);

    const leaf = service.getLeafContent(factId);
    assert.equal(leaf.found, true);
    assert.match(leaf.content ?? "", /ap-northeast-1/);

    console.log(
      formatMetricsLine({
        suite: "S4",
        metrics: {
          factMutationBlocked: true,
          hallucinatedAndSelfLoopRejected: blocked.rejectedEdges,
          timeTravelRejected: tt.rejectedEdges,
          conflictAlertsSurfaced: viewBeforeFix.conflictAlerts.length,
          staleMarkerPresent: viewStale.markdown.includes("🕒"),
          explicitCorrectionSuperseded: service.store.getKnowledgeNode(factId)?.state === "superseded",
          registeredToolsCount: registeredTools.length,
        },
      }),
    );

    await service.close();
  });
});
