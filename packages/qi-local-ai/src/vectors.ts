// P-0001, D-0001, F-0001
import type { SqliteDatabase } from "./sqlite.js";
import type { EmbeddingProvider, VectorSpaceMeta } from "./types.js";

const VECTOR_META_KEY = "vector_space_meta";

export class VectorSpaceMismatchError extends Error {
  constructor(
    readonly stored: VectorSpaceMeta,
    readonly active: { readonly modelId: string; readonly dim: number },
  ) {
    super(
      `Vector space mismatch: stored=${stored.modelId}(dim=${stored.dim}), active=${active.modelId}(dim=${active.dim}). Run reindexEmbeddings before querying.`,
    );
    this.name = "VectorSpaceMismatchError";
  }
}

export function normalizeVector(input: ArrayLike<number>): Float32Array {
  const out = new Float32Array(input.length);
  let sumSq = 0;
  for (let i = 0; i < input.length; i += 1) {
    const v = input[i] ?? 0;
    if (!Number.isFinite(v)) {
      throw new Error(`Non-finite vector component at index ${i}`);
    }
    sumSq += v * v;
  }
  if (sumSq === 0) {
    return out;
  }
  const invNorm = 1 / Math.sqrt(sumSq);
  for (let i = 0; i < input.length; i += 1) {
    out[i] = (input[i] ?? 0) * invNorm;
  }
  return out;
}

export function encodeVector(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength).slice();
}

export function decodeVector(blob: Uint8Array, expectedDim?: number): Float32Array {
  if (blob.byteLength % 4 !== 0) {
    throw new Error(`Corrupt vector blob byteLength=${blob.byteLength}`);
  }
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  const vec = new Float32Array(copy.buffer);
  if (expectedDim !== undefined && vec.length !== expectedDim) {
    throw new Error(`Vector dimension mismatch: expected=${expectedDim}, got=${vec.length}`);
  }
  return vec;
}

export function cosineSimilarityNormalized(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: a=${a.length}, b=${b.length}`);
  }
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

export interface VectorCandidate<T> {
  readonly item: T;
  readonly vector: Float32Array;
}

export interface ScoredCandidate<T> {
  readonly item: T;
  readonly score: number;
  readonly vector: Float32Array;
}

export function topKCosine<T>(
  query: Float32Array,
  candidates: readonly VectorCandidate<T>[],
  options: { readonly topK: number; readonly minScore?: number },
): ScoredCandidate<T>[] {
  const minScore = options.minScore ?? -Infinity;
  const matched: ScoredCandidate<T>[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const score = cosineSimilarityNormalized(query, candidate.vector);
    if (score >= minScore) {
      matched.push({ item: candidate.item, score, vector: candidate.vector });
    }
  }
  matched.sort((a, b) => b.score - a.score);
  return matched.slice(0, Math.max(0, options.topK));
}

export function mmrRerank<T>(
  candidates: readonly ScoredCandidate<T>[],
  options: {
    readonly topK: number;
    readonly lambda?: number;
    readonly scoreBoost?: (item: T) => number;
  },
): ScoredCandidate<T>[] {
  const lambda = options.lambda ?? 0.75;
  const boostFn = options.scoreBoost ?? (() => 0);
  const pool = [...candidates];
  const selected: ScoredCandidate<T>[] = [];
  while (selected.length < options.topK && pool.length > 0) {
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      const cand = pool[i]!;
      const base = cand.score + boostFn(cand.item);
      let maxRedundancy = 0;
      for (let j = 0; j < selected.length; j += 1) {
        const sim = cosineSimilarityNormalized(cand.vector, selected[j]!.vector);
        if (sim > maxRedundancy) maxRedundancy = sim;
      }
      const mmr = lambda * base - (1 - lambda) * maxRedundancy;
      if (mmr > bestVal) {
        bestVal = mmr;
        bestIdx = i;
      }
    }
    const picked = pool.splice(bestIdx, 1)[0];
    if (picked) selected.push(picked);
  }
  return selected;
}

export function readVectorSpaceMeta(db: SqliteDatabase): VectorSpaceMeta | null {
  const raw = db.getMeta(VECTOR_META_KEY);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as VectorSpaceMeta;
  if (
    typeof parsed.modelId !== "string" ||
    typeof parsed.dim !== "number" ||
    typeof parsed.threshold !== "number"
  ) {
    throw new Error("Corrupt vector_space_meta in SQLite meta table");
  }
  return parsed;
}

export function writeVectorSpaceMeta(db: SqliteDatabase, meta: VectorSpaceMeta, nowMs = Date.now()): void {
  db.setMeta(VECTOR_META_KEY, JSON.stringify(meta), nowMs);
}

export function verifyVectorSpaceMeta(
  db: SqliteDatabase,
  provider: EmbeddingProvider,
  defaultMeta?: { readonly threshold: number; readonly calibrationVersion: string; readonly nowMs?: number },
): VectorSpaceMeta {
  const stored = readVectorSpaceMeta(db);
  if (!stored) {
    const initialized: VectorSpaceMeta = {
      modelId: provider.modelId,
      dim: provider.dim,
      threshold: defaultMeta?.threshold ?? 0.6,
      calibrationVersion: defaultMeta?.calibrationVersion ?? "uncalibrated-v1",
      calibratedAt: defaultMeta?.nowMs ?? Date.now(),
    };
    writeVectorSpaceMeta(db, initialized, initialized.calibratedAt);
    return initialized;
  }
  if (stored.modelId !== provider.modelId || stored.dim !== provider.dim) {
    throw new VectorSpaceMismatchError(stored, { modelId: provider.modelId, dim: provider.dim });
  }
  return stored;
}

export interface ReindexSourceRecord {
  readonly id: string;
  readonly text: string;
}

export async function reindexEmbeddings(
  db: SqliteDatabase,
  provider: EmbeddingProvider,
  options: {
    readonly loadSources: () => ReindexSourceRecord[];
    readonly writeEmbedding: (id: string, blob: Uint8Array) => void;
    readonly threshold: number;
    readonly calibrationVersion: string;
    readonly nowMs?: number;
  },
): Promise<{ readonly reindexedCount: number; readonly meta: VectorSpaceMeta }> {
  const sources = options.loadSources();
  const vectors = sources.length > 0 ? await provider.embedPassages(sources.map((s) => s.text)) : [];
  const blobs = vectors.map((v) => encodeVector(normalizeVector(v)));
  const nowMs = options.nowMs ?? Date.now();
  const meta: VectorSpaceMeta = {
    modelId: provider.modelId,
    dim: provider.dim,
    threshold: options.threshold,
    calibrationVersion: options.calibrationVersion,
    calibratedAt: nowMs,
  };
  db.runInTransaction(() => {
    for (let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const blob = blobs[i];
      if (source && blob) {
        options.writeEmbedding(source.id, blob);
      }
    }
    writeVectorSpaceMeta(db, meta, nowMs);
  });
  return { reindexedCount: sources.length, meta };
}
