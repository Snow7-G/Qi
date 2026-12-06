// P-0001, D-0001, F-0004
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  DeterministicTestEmbeddingProvider,
  FastLlmDecisionEngine,
  ScriptedDecisionEngine,
  createFixedClock,
} from "@qi/local-ai";
import { QiMemoryService } from "@qi/memory";
import {
  LlmKnowledgeExtractor,
  LlmKnowledgeReviewer,
  QiKnowledgeService,
} from "@qi/knowledge";
import { formatMetricsLine } from "../dist/index.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "dist" || entry === "node_modules") continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectTsFiles(full, out);
    } else if (/\.(ts|mts|js|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const ALLOWED_COMMENT_RE = /^\s*\/\/\s*(P-\d+|D-\d+|F-\d+|@ts-|eslint-)/;

describe("S6: Fault Injection & Static-Guard Compliance", () => {
  it("fails closed under malformed JSON, NaN scores, unknown enums, and timeouts while preserving SQLite integrity", async () => {
    const clock = createFixedClock(1_700_000_000_000);
    const embedder = new DeterministicTestEmbeddingProvider({ modelId: "s6-v1", dim: 128 });

    const brokenLlm = {
      async complete() {
        return "```json\n{ malformed truncated";
      },
    };
    const brokenDecision = new FastLlmDecisionEngine(brokenLlm);
    const choiceBad = await brokenDecision.choice({
      state: { x: 1 },
      instruction: "pick",
      options: ["a", "b"] as const,
    });
    assert.equal(choiceBad.ok, false);

    const nanDecision = new ScriptedDecisionEngine({
      onScore: () => ({
        scores: {
          task_relevance: Number.NaN,
          novelty: 1.8,
          reusability: -0.2,
          storage_value: 0.9,
          verified_resolution: 0.9,
        },
      }),
      onChoice: () => ({ choice: "UNKNOWN_ENUM", confidence: 0.9 }),
    });
    const knowledge = new QiKnowledgeService({
      embedder,
      decisionEngine: nanDecision,
      extractor: new LlmKnowledgeExtractor(brokenLlm),
      reviewer: new LlmKnowledgeReviewer(brokenLlm),
      clock,
    });
    const dropRes = await knowledge.precipitateDirect(
      {
        sessionId: "s-fault",
        turnRef: "t1",
        userText: "Long enough input sentence for gate1 fault injection testing with NaN scores.",
        assistantText: "Assistant reply for fault injection.",
      },
      "dreaming",
    );
    assert.equal(dropRes.gate1Decision, "DROP");
    assert.equal(knowledge.store.integrityCheck(), true);

    const timeoutDecision = new ScriptedDecisionEngine({
      onChoice: () => new Promise(() => undefined),
    });
    const timedOut = await timeoutDecision.choice({
      state: {},
      instruction: "timeout test",
      options: ["a", "b"] as const,
      timeoutMs: 25,
    });
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.error ?? "", /timed out/i);

    const memory = new QiMemoryService({
      dbPath: ":memory:",
      embedder,
      consolidator: {
        async consolidate() {
          return [
            { action: "INVALID_OP" as never, summary: "bad", sourceExcerptIds: ["missing"] },
            { action: "UPDATE", targetItemId: "nonexistent", summary: "bad", sourceExcerptIds: ["missing"] },
          ];
        },
      },
      clock,
    });
    const memOut = await memory.ingestTurns("s-fault-mem", [
      { turnIndex: 1, role: "user", content: "Test fault injection resilience in memory store." },
    ]);
    assert.equal(memOut.appliedOps.every((op) => op.action === "REJECTED_MALFORMED"), true);
    assert.equal(memory.integrityCheck(), true);

    await knowledge.close();
    await memory.close();
  });

  it("enforces <=500 lines per file and zero prose comments across all new qi source files", () => {
    const dirs = [
      path.join(REPO_ROOT, "packages/qi-local-ai"),
      path.join(REPO_ROOT, "packages/qi-memory"),
      path.join(REPO_ROOT, "packages/qi-knowledge"),
      path.join(REPO_ROOT, "packages/qi-acceptance"),
      path.join(REPO_ROOT, "apps/desktop/electron/qi"),
    ];
    const files = dirs.flatMap((d) => collectTsFiles(d));
    assert.ok(files.length > 0);

    const oversize: string[] = [];
    const proseComments: string[] = [];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      const lines = content.split("\n");
      const rel = path.relative(REPO_ROOT, file);
      if (lines.length > 500) {
        oversize.push(`${rel} (${lines.length} lines)`);
      }
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!;
        if (/^\s*\/\//.test(line) && !ALLOWED_COMMENT_RE.test(line)) {
          proseComments.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
        if (/^\s*\/\*/.test(line)) {
          proseComments.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      }
    }

    assert.deepEqual(oversize, []);
    assert.deepEqual(proseComments, []);

    console.log(
      formatMetricsLine({
        suite: "S6",
        metrics: {
          checkedFiles: files.length,
          oversizeFiles: oversize.length,
          proseCommentViolations: proseComments.length,
          sqliteIntegrityOk: true,
        },
      }),
    );
  });
});
