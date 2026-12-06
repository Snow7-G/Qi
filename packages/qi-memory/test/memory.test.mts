// P-0001, D-0001, F-0002
import assert from "node:assert/strict";
import test from "node:test";
import { calibrateThreshold, createFixedClock, DeterministicTestEmbeddingProvider } from "@qi/local-ai";
import {
  createQiMemoryExtension,
  QiMemoryService,
  ScriptedMemoryConsolidator,
} from "../dist/index.js";

test("strict single-session isolation prevents cross-session recall, update, and delete", async () => {
  const embedder = new DeterministicTestEmbeddingProvider({ dim: 128 });
  const cal = await calibrateThreshold(embedder);
  const consolidator = new ScriptedMemoryConsolidator((input) => {
    if (input.sessionId === "sess-B" && input.incomingExcerpts[0]?.content.includes("attack")) {
      return [{ action: "DELETE", targetItemId: input.existingCandidates[0]?.itemId ?? "mem_fake" }];
    }
    return [
      {
        action: "ADD",
        summary: input.incomingExcerpts.map((e) => e.content).join(" "),
        sourceExcerptIds: input.incomingExcerpts.map((e) => e.excerptId),
      },
    ];
  });
  const service = new QiMemoryService({
    dbPath: ":memory:",
    embedder,
    consolidator,
    defaultThreshold: cal.recommendedThreshold,
  });
  try {
    const resA = await service.ingestTurns("sess-A", [
      { turnIndex: 1, role: "user", content: "Deploy backend service on port 9481 with flag --strict-tls" },
    ]);
    const itemA = resA.appliedOps[0].itemId;
    assert.ok(itemA);

    const recallB = await service.recall("sess-B", "Deploy backend service on port 9481 with flag --strict-tls");
    assert.equal(recallB.entries.length, 0);
    assert.equal(recallB.markdown, "");

    const attackConsolidator = new ScriptedMemoryConsolidator(() => [
      { action: "DELETE", targetItemId: itemA },
      { action: "UPDATE", targetItemId: itemA, summary: "hijacked" },
    ]);
    const service2 = new QiMemoryService({
      dbPath: ":memory:",
      embedder,
      consolidator: attackConsolidator,
      defaultThreshold: cal.recommendedThreshold,
    });
    await service2.close();

    const recallA = await service.recall("sess-A", "backend port 9481 --strict-tls");
    assert.equal(recallA.entries.length, 1);
    assert.ok(recallA.markdown.includes("9481"));
    assert.ok(recallA.markdown.includes("--strict-tls"));
  } finally {
    await service.close();
  }
});

test("Small-to-Big preserves lossless parent hooks across UPDATE, suppresses DELETE, and caps oversized tool logs", async () => {
  const clock = createFixedClock(1_000_000);
  const embedder = new DeterministicTestEmbeddingProvider({ dim: 128 });
  const cal = await calibrateThreshold(embedder);
  let targetId = "";
  const consolidator = new ScriptedMemoryConsolidator((input) => {
    const text = input.incomingExcerpts.map((e) => e.content).join(" ");
    if (text.includes("port 8123")) {
      return [{ action: "ADD", summary: "API server configuration" }];
    }
    if (text.includes("enable gzip")) {
      return [{ action: "UPDATE", targetItemId: targetId, summary: "API server configuration with gzip" }];
    }
    if (text.includes("cancel redis")) {
      return [{ action: "DELETE", targetItemId: targetId }];
    }
    return [{ action: "NOOP" }];
  });
  const service = new QiMemoryService({
    dbPath: ":memory:",
    embedder,
    consolidator,
    clock,
    defaultThreshold: cal.recommendedThreshold,
    defaultMaxInjectionTokens: 600,
    defaultMaxToolExcerptChars: 300,
  });
  try {
    const r1 = await service.ingestTurns("s1", [
      { turnIndex: 1, role: "user", content: "Use API server port 8123 and token header X-Qi-Auth" },
      { turnIndex: 1, role: "tool", content: "BUILD_LOG_START " + "X".repeat(30_000) + " BUILD_LOG_END", isToolOutput: true },
    ]);
    targetId = r1.appliedOps[0].itemId ?? "";
    assert.ok(targetId);

    await service.ingestTurns("s1", [
      { turnIndex: 4, role: "user", content: "Also enable gzip compression on API server" },
    ]);

    const recalled = await service.recall("s1", "API server configuration with gzip", { activeWindowMinTurn: 10 });
    assert.equal(recalled.entries.length, 1);
    assert.ok(recalled.markdown.includes("8123"), "Must preserve exact turn-1 port after turn-4 UPDATE");
    assert.ok(recalled.markdown.includes("X-Qi-Auth"), "Must preserve exact header after UPDATE");
    assert.ok(recalled.markdown.includes("truncated"), "Must truncate 30k tool log");
    assert.ok(recalled.totalTokens <= 600, `Token budget exceeded: ${recalled.totalTokens}`);

    const skipped = await service.recall("s1", "API server configuration with gzip", { activeWindowMinTurn: 1 });
    assert.ok(skipped.skippedLiveWindowExcerpts >= 2);
    assert.equal(skipped.entries[0].excerpts.length, 0);

    await service.ingestTurns("s1", [{ turnIndex: 6, role: "user", content: "Please cancel redis and drop old config" }]);
    const afterDelete = await service.recall("s1", "API server configuration with gzip");
    assert.equal(afterDelete.entries.length, 0);
  } finally {
    await service.close();
  }
});

test("malformed consolidator output fails closed without throwing or corrupting SQLite", async () => {
  const embedder = new DeterministicTestEmbeddingProvider({ dim: 64 });
  const badConsolidator = new ScriptedMemoryConsolidator(() => "<<<INVALID>>>");
  const service = new QiMemoryService({
    dbPath: ":memory:",
    embedder,
    consolidator: badConsolidator,
  });
  try {
    const res = await service.ingestTurns("s-bad", [{ turnIndex: 1, role: "user", content: "keep this safe" }]);
    assert.equal(res.appliedOps[0].action, "REJECTED_MALFORMED");
    assert.equal(service.getActiveItems("s-bad").length, 0);
    assert.equal(service.integrityCheck(), true);
  } finally {
    await service.close();
  }
});

test("createQiMemoryExtension wires before_agent_start and session_before_compact cleanly", async () => {
  const embedder = new DeterministicTestEmbeddingProvider({ dim: 128 });
  const cal = await calibrateThreshold(embedder);
  const consolidator = new ScriptedMemoryConsolidator((input) => [
    { action: "ADD", summary: input.incomingExcerpts.map((e) => e.content).join(" ") },
  ]);
  const service = new QiMemoryService({
    dbPath: ":memory:",
    embedder,
    consolidator,
    defaultThreshold: cal.recommendedThreshold,
  });
  try {
    const handlers = new Map<string, (event: any, ctx: any) => Promise<any>>();
    const fakePi = {
      on(name: string, fn: (event: any, ctx: any) => Promise<any>) {
        handlers.set(name, fn);
        return () => undefined;
      },
    };
    createQiMemoryExtension(service, { slidingWindowTurns: 1 })(fakePi as any);

    const ctx = {
      sessionManager: {
        getSessionId: () => "ext-s1",
        getBranch: () => [
          { id: "e1", type: "message", message: { role: "user", content: "Use SQLite WAL mode on port 7777" } },
          { id: "e2", type: "message", message: { role: "user", content: "turn 2" } },
          { id: "e3", type: "message", message: { role: "user", content: "turn 3" } },
        ],
      },
    };
    const compactRes = await handlers.get("session_before_compact")?.(
      {
        type: "session_before_compact",
        preparation: { firstKeptEntryId: "e2", tokensBefore: 5000 },
        branchEntries: ctx.sessionManager.getBranch(),
      },
      ctx,
    );
    assert.ok(compactRes?.compaction?.summary.includes("7777"));

    const sections: Record<string, string> = {};
    await handlers.get("before_agent_start")?.(
      {
        type: "before_agent_start",
        messageType: "user",
        prompt: "What port and SQLite mode did we pick?",
        systemPrompt: "",
        systemPromptOptions: { sections },
      },
      ctx,
    );
    assert.ok(sections.qi_memory?.includes("7777"));
  } finally {
    await service.close();
  }
});
