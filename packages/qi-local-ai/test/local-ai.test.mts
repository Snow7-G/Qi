// P-0001, D-0001, F-0001
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import {
  calibrateThreshold,
  cosineSimilarityNormalized,
  createFixedClock,
  decodeVector,
  DeterministicTestEmbeddingProvider,
  encodeVector,
  estimateTokens,
  extractStrictJson,
  FastLlmDecisionEngine,
  hashNormalizedText,
  mmrRerank,
  normalizeVector,
  reindexEmbeddings,
  ScriptedDecisionEngine,
  SqliteDatabase,
  topKCosine,
  truncateWithMarker,
  VectorSpaceMismatchError,
  verifyVectorSpaceMeta,
} from "../dist/index.js";

test("SqliteDatabase enforces foreign keys, migrations, and atomic transaction rollback", () => {
  const db = new SqliteDatabase(":memory:");
  try {
    db.migrate([
      {
        version: 1,
        sql: `
          CREATE TABLE parents (id TEXT PRIMARY KEY);
          CREATE TABLE children (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id));
        `,
      },
    ]);
    assert.equal(db.getMeta("schema_version"), "1");
    assert.equal(db.integrityCheck(), true);
    assert.throws(() => {
      db.prepare("INSERT INTO children (id, parent_id) VALUES (?, ?)").run("c1", "missing");
    });
    assert.throws(() => {
      db.runInTransaction(() => {
        db.prepare("INSERT INTO parents (id) VALUES (?)").run("p1");
        throw new Error("abort tx");
      });
    });
    const row = db.prepare("SELECT id FROM parents WHERE id = ?").get("p1");
    assert.equal(row, undefined);
  } finally {
    db.close();
  }
});

test("vector encode/decode round-trip and <20ms p95 scan over 3,000 384-d vectors", async () => {
  const embedder = new DeterministicTestEmbeddingProvider({ dim: 384 });
  const query = await embedder.embedQuery("macOS Electron SDKROOT swiftc build error");
  const blob = encodeVector(query);
  const decoded = decodeVector(blob, 384);
  assert.ok(Math.abs(cosineSimilarityNormalized(query, decoded) - 1) < 1e-5);

  const candidates = [];
  for (let i = 0; i < 3000; i += 1) {
    const vec = await embedder.embedPassage(i === 1337 ? "macOS Electron SDKROOT swiftc build error fix" : `random unrelated item number ${i} topic ${i % 97}`);
    candidates.push({ item: { id: `n-${i}` }, vector: vec });
  }
  const durations: number[] = [];
  for (let run = 0; run < 20; run += 1) {
    const start = performance.now();
    const top = topKCosine(query, candidates, { topK: 5 });
    durations.push(performance.now() - start);
    assert.equal(top[0].item.id, "n-1337");
  }
  durations.sort((a, b) => a - b);
  const p95 = durations[Math.floor(durations.length * 0.95)];
  assert.ok(p95 < 20, `Expected p95 cosine scan < 20ms, got ${p95.toFixed(2)}ms`);

  const reranked = mmrRerank(topKCosine(query, candidates, { topK: 5 }), { topK: 3, lambda: 0.7 });
  assert.equal(reranked.length, 3);
});

test("empirical threshold calibration shifts between orthogonal and E5-like compressed spaces", async () => {
  const ortho = new DeterministicTestEmbeddingProvider({ modelId: "ortho-v1", dim: 384, anisotropyFloor: 0 });
  const compressed = new DeterministicTestEmbeddingProvider({ modelId: "e5-sim-v1", dim: 384, anisotropyFloor: 0.72 });

  const orthoReport = await calibrateThreshold(ortho);
  const compressedReport = await calibrateThreshold(compressed);

  assert.equal(orthoReport.separable, true);
  assert.equal(compressedReport.separable, true);
  assert.ok(compressedReport.negativeP95 > 0.65, `Expected E5-like negative p95 > 0.65, got ${compressedReport.negativeP95}`);
  assert.ok(compressedReport.recommendedThreshold > orthoReport.recommendedThreshold + 0.3);
});

test("verifyVectorSpaceMeta blocks mixed-model reads until reindexEmbeddings completes", async () => {
  const db = new SqliteDatabase(":memory:");
  try {
    db.exec("CREATE TABLE items (id TEXT PRIMARY KEY, text TEXT NOT NULL, embedding BLOB NOT NULL);");
    const p1 = new DeterministicTestEmbeddingProvider({ modelId: "model-a", dim: 64 });
    const p2 = new DeterministicTestEmbeddingProvider({ modelId: "model-b", dim: 128 });
    verifyVectorSpaceMeta(db, p1, { threshold: 0.5, calibrationVersion: "c1" });
    const v1 = encodeVector(await p1.embedPassage("alpha beta"));
    db.prepare("INSERT INTO items (id, text, embedding) VALUES (?, ?, ?)").run("i1", "alpha beta", v1);

    assert.throws(() => verifyVectorSpaceMeta(db, p2), VectorSpaceMismatchError);

    const res = await reindexEmbeddings(db, p2, {
      loadSources: () =>
        db
          .prepare("SELECT id, text FROM items")
          .all()
          .map((r) => ({ id: String(r.id), text: String(r.text) })),
      writeEmbedding: (id, blob) => {
        db.prepare("UPDATE items SET embedding = ? WHERE id = ?").run(blob, id);
      },
      threshold: 0.75,
      calibrationVersion: "c2",
    });
    assert.equal(res.reindexedCount, 1);
    const meta = verifyVectorSpaceMeta(db, p2);
    assert.equal(meta.modelId, "model-b");
    assert.equal(meta.dim, 128);
    assert.equal(meta.threshold, 0.75);
  } finally {
    db.close();
  }
});

test("DecisionEngine validates normal outputs and fails closed on malformed or out-of-range outputs", async () => {
  const valid = new ScriptedDecisionEngine({
    onChoice: () => ({ choice: "PASS_DIRECT", confidence: 0.92 }),
    onNoul: () => ({ probability: 0.85 }),
    onScore: () => ({ scores: { relevance: 0.9, verified: 0.8 } }),
  });
  const c1 = await valid.choice({ state: {}, instruction: "route", options: ["DROP", "PASS_DIRECT"] as const });
  assert.equal(c1.ok, true);
  assert.equal(c1.choice, "PASS_DIRECT");
  const n1 = await valid.noul({ state: {}, instruction: "dissatisfied?", threshold: 0.7 });
  assert.equal(n1.ok, true);
  assert.equal(n1.verdict, "yes");
  const s1 = await valid.score({
    state: {},
    dimensions: [
      { name: "relevance", instruction: "r" },
      { name: "verified", instruction: "v" },
    ],
  });
  assert.equal(s1.ok, true);
  assert.equal(s1.scores.verified, 0.8);

  const faulty = new ScriptedDecisionEngine({
    onChoice: () => ({ choice: "HALLUCINATED_OPTION", confidence: 0.9 }),
    onNoul: () => ({ probability: Number.NaN }),
    onScore: () => ({ scores: { relevance: 1.5, verified: -0.2 } }),
  });
  assert.equal((await faulty.choice({ state: {}, instruction: "route", options: ["DROP", "PASS_DIRECT"] as const })).ok, false);
  assert.equal((await faulty.noul({ state: {}, instruction: "dissatisfied?" })).ok, false);
  assert.equal(
    (
      await faulty.score({
        state: {},
        dimensions: [
          { name: "relevance", instruction: "r" },
          { name: "verified", instruction: "v" },
        ],
      })
    ).ok,
    false,
  );

  const malformedLlm = new FastLlmDecisionEngine({
    complete: async () => "not valid json at all {{{",
  });
  const cBad = await malformedLlm.choice({ state: {}, instruction: "route", options: ["A", "B"] as const });
  assert.equal(cBad.ok, false);
  assert.equal(cBad.choice, null);
});

test("utility helpers hash deterministically, truncate with marker, and parse fenced JSON", () => {
  const clock = createFixedClock(1000);
  clock.advance(500);
  assert.equal(clock.now(), 1500);
  assert.equal(hashNormalizedText("hello   world\r\n"), hashNormalizedText("  hello world "));
  assert.ok(estimateTokens("中文测试与English tokens") > 4);
  const truncated = truncateWithMarker("A".repeat(2000), 200, "ex-1");
  assert.ok(truncated.length <= 210);
  assert.ok(truncated.includes("excerpt_id=ex-1"));
  const parsed = extractStrictJson("```json\n{\"a\":1}\n```");
  assert.equal(parsed.ok, true);
  assert.throws(() => normalizeVector([1, Number.NaN]));
});
