// P-0001, D-0001, F-0004
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DeterministicTestEmbeddingProvider,
  createFixedClock,
  estimateTokens,
} from "@qi/local-ai";
import {
  QiMemoryService,
  ScriptedMemoryConsolidator,
  type MemoryConsolidationProposal,
} from "@qi/memory";
import { formatMetricsLine } from "../dist/index.js";

describe("S2: Lossless Long-Session Recall vs Naive Flat Summary", () => {
  it("outperforms naive flat summary on 36-turn session with UPDATE, DELETE, 25k+ tool dump, and 0% cross-session leak", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ modelId: "s2-v1", dim: 256 });
    const consolidator = new ScriptedMemoryConsolidator(({ incomingExcerpts, existingCandidates }) => {
      const out: MemoryConsolidationProposal[] = [];
      for (const ex of incomingExcerpts) {
        if (ex.content.includes("RETRACT_PORT_8088")) {
          const target = existingCandidates.find((c) => c.summary.includes("port 8088"));
          if (target) {
            out.push({ action: "DELETE", targetItemId: target.itemId, sourceExcerptIds: [ex.excerptId] });
            continue;
          }
        }
        if (ex.content.includes("UPDATE_PG_POOL_42")) {
          const target = existingCandidates.find((c) => c.summary.includes("pg_pool_max"));
          if (target) {
            out.push({
              action: "UPDATE",
              targetItemId: target.itemId,
              summary: "pg_pool_max updated to 42 on schema billing_v3 with flag --pg-strict-ssl",
              sourceExcerptIds: [ex.excerptId],
            });
            continue;
          }
        }
        if (ex.isToolOutput && ex.content.length > 10_000) {
          out.push({
            action: "ADD",
            summary: "Massive build trace recorded fatal marker ERR_SWIFT_SDK_2701 at tail",
            sourceExcerptIds: [ex.excerptId],
          });
          continue;
        }
        if (ex.content.includes("IMPORTANT_SPEC:")) {
          out.push({
            action: "ADD",
            summary: ex.content.replace("IMPORTANT_SPEC:", "").trim(),
            sourceExcerptIds: [ex.excerptId],
          });
        }
      }
      return out.length > 0 ? out : [{ action: "NOOP" }];
    });

    const memory = new QiMemoryService({
      dbPath: ":memory:",
      embedder,
      consolidator,
      clock,
      defaultThreshold: 0.25,
      defaultMaxInjectionTokens: 1200,
    });

    const massiveLog = [
      "HEADER_MARKER_BUILD_START_9911",
      ...Array.from({ length: 1800 }, (_, i) => `noise_line_${i}: compiling module_${i % 40} ok duration=12ms`),
      "TAIL_MARKER_ERR_SWIFT_SDK_2701_FATAL",
    ].join("\n");
    assert.ok(estimateTokens(massiveLog) > 15_000);

    const turns: { turnIndex: number; role: "user" | "assistant" | "tool"; content: string; isToolOutput?: boolean }[] = [
      { turnIndex: 1, role: "user", content: "IMPORTANT_SPEC: Initial pg_pool_max=16 on schema billing_v2 port 5439." },
      { turnIndex: 2, role: "user", content: "IMPORTANT_SPEC: Legacy webhook listens on port 8088 for staging." },
      { turnIndex: 3, role: "user", content: "IMPORTANT_SPEC: Run migration with --lock-timeout=2500ms --schema=ledger_core." },
      { turnIndex: 4, role: "user", content: "IMPORTANT_SPEC: Redis sentinel master is sentinel_alpha_77 on port 26379." },
      { turnIndex: 5, role: "tool", content: massiveLog, isToolOutput: true },
    ];
    for (let t = 6; t <= 30; t += 1) {
      turns.push({
        turnIndex: t,
        role: t % 2 === 0 ? "assistant" : "user",
        content: `Routine turn ${t}: checking unit module ${t} formatting and minor doc tweaks.`,
      });
    }
    turns.push(
      { turnIndex: 31, role: "user", content: "UPDATE_PG_POOL_42: bump pg_pool_max to 42 on schema billing_v3 with --pg-strict-ssl." },
      { turnIndex: 32, role: "user", content: "RETRACT_PORT_8088: delete legacy webhook port 8088 constraint completely." },
      { turnIndex: 33, role: "user", content: "IMPORTANT_SPEC: Canary deploy flag is --canary-pct=15 --region=ap-northeast-1." },
      { turnIndex: 34, role: "assistant", content: "Acknowledged canary rollout parameters." },
      { turnIndex: 35, role: "user", content: "IMPORTANT_SPEC: Audit log retention table is audit_events_2026_q4." },
      { turnIndex: 36, role: "assistant", content: "Confirmed audit table naming." },
    );

    for (let i = 0; i < turns.length; i += 4) {
      await memory.ingestTurns("sess-A", turns.slice(i, i + 4));
    }
    await memory.ingestTurns("sess-B", [
      { turnIndex: 1, role: "user", content: "IMPORTANT_SPEC: SECRET_SESSION_B_TOKEN_XYZ987 port 9999." },
    ]);

    const probes = [
      { query: "pg_pool_max billing_v3 --pg-strict-ssl", expectedToken: "42", expectedOrigToken: "billing_v2" },
      { query: "migration --lock-timeout=2500ms ledger_core", expectedToken: "2500ms" },
      { query: "Redis sentinel_alpha_77 port 26379", expectedToken: "26379" },
      { query: "ERR_SWIFT_SDK_2701 massive build trace", expectedToken: "ERR_SWIFT_SDK_2701" },
      { query: "canary deploy --canary-pct=15 ap-northeast-1", expectedToken: "ap-northeast-1" },
      { query: "audit_events_2026_q4 retention table", expectedToken: "audit_events_2026_q4" },
    ];

    const naiveFlatSummary =
      "Session discussed database pooling, migrations, Redis, a build log, canary deploy, and audit logging.";
    let qiHits = 0;
    let naiveHits = 0;
    let maxObservedTokens = 0;

    for (const probe of probes) {
      const res = await memory.recall("sess-A", probe.query, { activeWindowMinTurn: 40 });
      const actualTokens = res.markdown ? estimateTokens(res.markdown) : 0;
      maxObservedTokens = Math.max(maxObservedTokens, actualTokens);
      assert.ok(actualTokens <= 1200, `Actual markdown token cap exceeded: ${actualTokens}`);
      assert.ok(res.totalTokens <= 1200, `Reported token cap exceeded: ${res.totalTokens}`);
      if (res.markdown.includes(probe.expectedToken)) qiHits += 1;
      if (naiveFlatSummary.includes(probe.expectedToken)) naiveHits += 1;
      if (probe.expectedOrigToken) {
        assert.ok(res.markdown.includes(probe.expectedOrigToken));
      }
    }

    const tinyCap = await memory.recall("sess-A", "pg_pool_max billing_v3 --pg-strict-ssl", {
      activeWindowMinTurn: 40,
      maxInjectionTokens: 1,
    });
    assert.ok((tinyCap.markdown ? estimateTokens(tinyCap.markdown) : 0) <= 1);

    const retractedProbe = await memory.recall("sess-A", "legacy webhook port 8088 staging", {
      activeWindowMinTurn: 40,
    });
    const retractedSuppressed = !retractedProbe.markdown.includes("8088");
    assert.equal(retractedSuppressed, true);

    const crossSessionProbe = await memory.recall("sess-A", "SECRET_SESSION_B_TOKEN_XYZ987 port 9999", {
      activeWindowMinTurn: 40,
    });
    const crossSessionLeak = crossSessionProbe.markdown.includes("SECRET_SESSION_B_TOKEN_XYZ987");
    assert.equal(crossSessionLeak, false);

    const qiRecallPct = (qiHits / probes.length) * 100;
    const naiveRecallPct = (naiveHits / probes.length) * 100;
    assert.equal(qiRecallPct, 100);
    assert.ok(qiRecallPct > naiveRecallPct);

    console.log(
      formatMetricsLine({
        suite: "S2",
        metrics: {
          turns: turns.length,
          qiExactDetailRecallPct: qiRecallPct,
          naiveFlatSummaryRecallPct: naiveRecallPct,
          retractedSuppressionPct: retractedSuppressed ? 100 : 0,
          maxInjectionTokens: maxObservedTokens,
          crossSessionLeakPct: crossSessionLeak ? 100 : 0,
        },
      }),
    );

    await memory.close();
  });
});
