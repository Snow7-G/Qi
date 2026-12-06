// P-0001, D-0001, F-0001
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { CalibrationPair, CalibrationReport, EmbeddingProvider } from "./types.js";
import { cosineSimilarityNormalized, normalizeVector } from "./vectors.js";

export const DEFAULT_BILINGUAL_CALIBRATION_PAIRS: readonly CalibrationPair[] = [
  { query: "macOS 打包 Electron 出现 Swift SDK 27.0 冲突怎么解决", passage: "打包 macOS 客户端遇到 xcrun swiftc SDK 27.0 版本不匹配时，指定 SDKROOT=MacOSX26.5.sdk 即可编过", positive: true },
  { query: "Electron macOS packaging xcrun swiftc SDK mismatch", passage: "Set SDKROOT to MacOSX26.5.sdk when xcrun swiftc fails against MacOSX27.0.sdk during desktop build", positive: true },
  { query: "pnpm install ENOENT node_modules vite", passage: "Run pnpm install from the repository working directory instead of --dir to avoid pnpm ENOENT mkdir errors", positive: true },
  { query: "如何配置自定义模型端点 Ollama", passage: "在自定义端点中填写 Ollama 的 OpenAI 兼容地址 http://localhost:11434/v1，密钥可留空", positive: true },
  { query: "SQLite WAL mode foreign keys concurrent writes", passage: "Enable PRAGMA journal_mode=WAL, foreign_keys=ON, and busy_timeout=5000 on SQLite startup", positive: true },
  { query: "前端页面按钮间距怎么调小一点", passage: "通过 CSS gap 和 padding token 调整按钮容器的内边距和组件间距", positive: true },
  { query: "TypeScript ESM import extension .js rule", passage: "With NodeNext moduleResolution in TypeScript, relative imports must use explicit .js extensions", positive: true },
  { query: "如何回滚某个会话写入的知识节点", passage: "按 node_hooks 中 role=produced 筛选该 session 产出并仅折叠无其他会话印证的节点", positive: true },
  { query: "今天晚上吃什么川菜好", passage: "打包 macOS 客户端遇到 xcrun swiftc SDK 27.0 版本不匹配时，指定 SDKROOT=MacOSX26.5.sdk 即可编过", positive: false },
  { query: "帮我写一首关于秋天的七言绝句", passage: "Enable PRAGMA journal_mode=WAL, foreign_keys=ON, and busy_timeout=5000 on SQLite startup", positive: false },
  { query: "北京明天天气预报气温多少度", passage: "With NodeNext moduleResolution in TypeScript, relative imports must use explicit .js extensions", positive: false },
  { query: "推荐几部好看的科幻电影", passage: "Run pnpm install from the repository working directory instead of --dir to avoid pnpm ENOENT mkdir errors", positive: false },
  { query: "macOS 打包 Electron 出现 Swift SDK 27.0 冲突怎么解决", passage: "通过 CSS gap 和 padding token 调整按钮容器的内边距和组件间距", positive: false },
  { query: "SQLite WAL mode foreign keys concurrent writes", passage: "在自定义端点中填写 Ollama 的 OpenAI 兼容地址 http://localhost:11434/v1，密钥可留空", positive: false },
  { query: "如何给宠物猫挑选猫粮", passage: "按 node_hooks 中 role=produced 筛选该 session 产出并仅折叠无其他会话印证的节点", positive: false },
  { query: "量子纠缠和相对论有什么区别", passage: "Set SDKROOT to MacOSX26.5.sdk when xcrun swiftc fails against MacOSX27.0.sdk during desktop build", positive: false },
  { query: "best way to cook pasta with garlic and olive oil for dinner", passage: "Enable PRAGMA journal_mode=WAL and foreign_keys=ON when opening local SQLite databases in production", positive: false },
  { query: "how to train a puppy with positive reinforcement and treats", passage: "Set SDKROOT to MacOSX26.5.sdk when xcrun swiftc fails against MacOSX27.0.sdk during desktop build", positive: false },
  { query: "weekend camping gear checklist with tent and sleeping bag", passage: "With NodeNext moduleResolution in TypeScript relative imports must use explicit extensions and valid types", positive: false },
  { query: "gardening tips for growing roses with compost in spring", passage: "Run pnpm install from the repository working directory instead of --dir to avoid mkdir errors", positive: false },
  { query: "classical violin bow grip posture and practice routine", passage: "Always validate configuration against target runtime constraints and confirm observable signals after rollout", positive: false },
  { query: "how to repair a bicycle flat tire on the trail", passage: "Always validate configuration against target runtime constraints and confirm observable signals after rollout", positive: false },
  { query: "favorite summer beach destinations in southern europe", passage: "Always validate configuration against target runtime constraints and confirm observable signals after rollout", positive: false },
  { query: "周末去公园野餐带什么水果和三明治比较好", passage: "打包 macOS 客户端遇到 xcrun swiftc SDK 27.0 版本不匹配时，指定 SDKROOT=MacOSX26.5.sdk 即可编过", positive: false },
];

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx] ?? 0;
}

function meanAndStd(values: readonly number[]): { readonly mean: number; readonly std: number } {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / values.length;
  return { mean, std: Math.sqrt(variance) };
}

export async function calibrateThreshold(
  provider: EmbeddingProvider,
  pairs: readonly CalibrationPair[] = DEFAULT_BILINGUAL_CALIBRATION_PAIRS,
): Promise<CalibrationReport> {
  const positives: number[] = [];
  const negatives: number[] = [];
  for (const pair of pairs) {
    const q = normalizeVector(await provider.embedQuery(pair.query));
    const p = normalizeVector(await provider.embedPassage(pair.passage));
    const sim = cosineSimilarityNormalized(q, p);
    if (pair.positive) positives.push(sim);
    else negatives.push(sim);
  }
  positives.sort((a, b) => a - b);
  negatives.sort((a, b) => a - b);
  const positiveMin = positives[0] ?? 0;
  const positiveP10 = percentile(positives, 0.1);
  const positiveMedian = percentile(positives, 0.5);
  const negativeP95 = percentile(negatives, 0.95);
  const negativeP99 = percentile(negatives, 0.99);
  const negativeMax = negatives[negatives.length - 1] ?? 0;
  const negStats = meanAndStd(negatives);
  const tailGuard = negStats.mean + 3.5 * negStats.std;
  const collapsed = negativeMax >= 0.999;
  const separable = !collapsed && negativeMax < positiveP10;
  const midpoint = negativeMax + (positiveMedian - negativeMax) * 0.72;
  const recommendedThreshold = collapsed
    ? 1.0001
    : separable
      ? Number(Math.min(positiveMedian - 0.005, Math.max(midpoint, tailGuard)).toFixed(4))
      : Number(Math.min(1.0001, Math.max(negativeP99 + 0.03, negativeMax + 0.015, tailGuard)).toFixed(4));
  return {
    modelId: provider.modelId,
    dim: provider.dim,
    positiveCount: positives.length,
    negativeCount: negatives.length,
    positiveMin,
    positiveP10,
    positiveMedian,
    negativeP95,
    negativeP99,
    negativeMax,
    recommendedThreshold,
    separable,
  };
}

const DETERMINISTIC_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "after",
  "before", "about", "what", "how", "your", "our", "are", "was", "were", "not",
  "can", "will", "should", "always", "use", "using", "to", "in", "of", "on",
  "at", "by", "as", "an", "be", "is", "it", "or",
]);

function tokenizeDeterministic(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  const asciiMatches = lower.match(/[a-z0-9_./:-]{2,}/g) ?? [];
  for (const word of asciiMatches) {
    if (DETERMINISTIC_STOPWORDS.has(word)) continue;
    tokens.push(word);
  }
  const cjk = lower.replace(/[^\u4e00-\u9fff]/g, "");
  for (let i = 0; i < cjk.length; i += 1) {
    const ch = cjk[i];
    if (ch) tokens.push(ch);
    if (i + 1 < cjk.length) {
      tokens.push(cjk.slice(i, i + 2));
    }
  }
  return tokens;
}

export interface DeterministicEmbeddingOptions {
  readonly modelId?: string;
  readonly dim?: number;
  readonly seed?: string;
  readonly anisotropyFloor?: number;
}

export class DeterministicTestEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dim: number;
  private readonly seed: string;
  private readonly anisotropyFloor: number;
  private readonly baselineVec: Float32Array;

  constructor(options: DeterministicEmbeddingOptions = {}) {
    this.modelId = options.modelId ?? "deterministic-test-v1";
    this.dim = options.dim ?? 384;
    this.seed = options.seed ?? "qi-seed-1";
    this.anisotropyFloor = options.anisotropyFloor ?? 0;
    this.baselineVec = new Float32Array(this.dim);
    if (this.anisotropyFloor > 0) {
      for (let i = 0; i < this.dim; i += 1) {
        this.baselineVec[i] = 1;
      }
      const norm = normalizeVector(this.baselineVec);
      this.baselineVec.set(norm);
    }
  }

  async embedQuery(text: string): Promise<Float32Array> {
    return this.compute(text);
  }

  async embedPassage(text: string): Promise<Float32Array> {
    return this.compute(text);
  }

  async embedPassages(texts: readonly string[]): Promise<Float32Array[]> {
    return texts.map((t) => this.compute(t));
  }

  private compute(text: string): Float32Array {
    const raw = new Float32Array(this.dim);
    const tokens = tokenizeDeterministic(text);
    for (const token of tokens) {
      const digest = createHash("sha256").update(`${this.seed}:${token}`).digest();
      const weight = token.length >= 2 ? 1.0 : 0.45;
      for (let k = 0; k < 4; k += 1) {
        const idx = digest.readUInt16BE(k * 2) % this.dim;
        const sign = ((digest[8 + k] ?? 0) & 1) === 0 ? 1 : -1;
        raw[idx] = (raw[idx] ?? 0) + sign * weight;
      }
    }
    const topicVec = normalizeVector(raw);
    if (this.anisotropyFloor <= 0) {
      return topicVec;
    }
    const proj = cosineSimilarityNormalized(topicVec, this.baselineVec);
    const orthoRaw = new Float32Array(this.dim);
    for (let i = 0; i < this.dim; i += 1) {
      orthoRaw[i] = (topicVec[i] ?? 0) - proj * (this.baselineVec[i] ?? 0);
    }
    const orthoTopic = normalizeVector(orthoRaw);
    const alpha = Math.sqrt(Math.min(0.95, Math.max(0, this.anisotropyFloor)));
    const beta = Math.sqrt(Math.max(0, 1 - alpha * alpha));
    const mixed = new Float32Array(this.dim);
    for (let i = 0; i < this.dim; i += 1) {
      mixed[i] = alpha * (this.baselineVec[i] ?? 0) + beta * (orthoTopic[i] ?? 0);
    }
    return normalizeVector(mixed);
  }
}

export interface OnnxE5Options {
  readonly modelId?: string;
  readonly cacheDir?: string;
  readonly localFilesOnly?: boolean;
  readonly dtype?: "q8" | "fp32" | "fp16";
  readonly remoteHost?: string;
}

interface TransformersPipeline {
  (input: string | string[], options: { pooling: "mean"; normalize: boolean }): Promise<{
    data: Float32Array | number[];
    dims: number[];
  }>;
}

export class OnnxE5SmallEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dim = 384;
  private readonly cacheDir?: string;
  private readonly localFilesOnly: boolean;
  private readonly dtype: "q8" | "fp32" | "fp16";
  private readonly remoteHost?: string;
  private pipelinePromise: Promise<TransformersPipeline> | null = null;

  constructor(options: OnnxE5Options = {}) {
    this.modelId = options.modelId ?? "Xenova/multilingual-e5-small";
    this.cacheDir = options.cacheDir;
    this.localFilesOnly = options.localFilesOnly ?? false;
    this.dtype = options.dtype ?? "q8";
    this.remoteHost = options.remoteHost;
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const pipe = await this.getPipeline();
    const out = await pipe(`query: ${text}`, { pooling: "mean", normalize: true });
    return normalizeVector(out.data);
  }

  async embedPassage(text: string): Promise<Float32Array> {
    const pipe = await this.getPipeline();
    const out = await pipe(`passage: ${text}`, { pooling: "mean", normalize: true });
    return normalizeVector(out.data);
  }

  async embedPassages(texts: readonly string[]): Promise<Float32Array[]> {
    const results: Float32Array[] = [];
    for (const text of texts) {
      results.push(await this.embedPassage(text));
    }
    return results;
  }

  private getPipeline(): Promise<TransformersPipeline> {
    if (!this.pipelinePromise) {
      this.pipelinePromise = this.loadPipeline().catch((error: unknown) => {
        this.pipelinePromise = null;
        throw error;
      });
    }
    return this.pipelinePromise;
  }

  private async loadPipeline(): Promise<TransformersPipeline> {
    const moduleName = "@huggingface/transformers";
    let mod: {
      env?: { cacheDir?: string; allowRemoteModels?: boolean; remoteHost?: string };
      pipeline: (task: string, model: string, opts?: Record<string, unknown>) => Promise<TransformersPipeline>;
    };
    try {
      mod = (await import(moduleName)) as typeof mod;
    } catch (primaryError) {
      const fallbackPath =
        process.env.QI_ONNX_MODULE_PATH?.trim() ||
        path.join(
          os.homedir(),
          ".local",
          "opt",
          "qi-onnx",
          "node_modules",
          "@huggingface",
          "transformers",
          "dist",
          "transformers.node.mjs",
        );
      if (existsSync(fallbackPath)) {
        mod = (await import(pathToFileURL(fallbackPath).href)) as typeof mod;
      } else {
        throw new Error(
          `Local ONNX embedding requires optional package "${moduleName}". Install it or switch to CompatibleHttpEmbeddingProvider. (${primaryError instanceof Error ? primaryError.message : String(primaryError)})`,
        );
      }
    }
    if (mod.env && this.cacheDir) {
      mod.env.cacheDir = this.cacheDir;
    }
    if (mod.env && this.remoteHost) {
      mod.env.remoteHost = this.remoteHost;
    }
    if (mod.env && this.localFilesOnly) {
      mod.env.allowRemoteModels = false;
    }
    return mod.pipeline("feature-extraction", this.modelId, {
      dtype: this.dtype,
      local_files_only: this.localFilesOnly,
    });
  }
}

export interface CompatibleHttpEmbeddingOptions {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly dim: number;
  readonly mode: "openai" | "ollama";
  readonly apiKey?: string;
  readonly timeoutMs?: number;
}

export class CompatibleHttpEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dim: number;
  private readonly baseUrl: string;
  private readonly mode: "openai" | "ollama";
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(options: CompatibleHttpEmbeddingOptions) {
    this.modelId = options.modelId;
    this.dim = options.dim;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.mode = options.mode;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  embedQuery(text: string): Promise<Float32Array> {
    return this.fetchBatch([text]).then((r) => {
      const first = r[0];
      if (!first) throw new Error("Empty embedding batch response");
      return first;
    });
  }

  embedPassage(text: string): Promise<Float32Array> {
    return this.fetchBatch([text]).then((r) => {
      const first = r[0];
      if (!first) throw new Error("Empty embedding batch response");
      return first;
    });
  }

  embedPassages(texts: readonly string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return Promise.resolve([]);
    return this.fetchBatch([...texts]);
  }

  private async fetchBatch(inputs: string[]): Promise<Float32Array[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = this.mode === "ollama" ? `${this.baseUrl}/api/embed` : `${this.baseUrl}/embeddings`;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
      const body =
        this.mode === "ollama"
          ? JSON.stringify({ model: this.modelId, input: inputs })
          : JSON.stringify({ model: this.modelId, input: inputs });
      const res = await fetch(url, { method: "POST", headers, body, signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Embedding HTTP ${res.status} from ${url}`);
      }
      const json = (await res.json()) as Record<string, unknown>;
      const rawVecs: number[][] =
        this.mode === "ollama"
          ? ((json.embeddings as number[][] | undefined) ?? [])
          : (((json.data as Array<{ embedding: number[] }> | undefined) ?? []).map((d) => d.embedding));
      if (rawVecs.length !== inputs.length) {
        throw new Error(`Embedding count mismatch: expected=${inputs.length}, got=${rawVecs.length}`);
      }
      return rawVecs.map((vec) => {
        if (!Array.isArray(vec) || vec.length !== this.dim) {
          throw new Error(`Embedding dimension mismatch: expected=${this.dim}, got=${Array.isArray(vec) ? vec.length : -1}`);
        }
        return normalizeVector(vec);
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
