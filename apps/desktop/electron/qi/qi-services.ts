// P-0001, D-0001, F-0004
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  CompatibleHttpEmbeddingProvider,
  DeterministicTestEmbeddingProvider,
  JevDecisionEngine,
  OllamaDecisionEngine,
  OnnxE5SmallEmbeddingProvider,
  ScriptedDecisionEngine,
  calibrateThreshold,
  type DecisionEngine,
  type EmbeddingProvider,
  type TextCompletionClient,
} from "@qi/local-ai";
import {
  HeuristicKnowledgeReviewer,
  LlmKnowledgeExtractor,
  LlmKnowledgeReviewer,
  QiKnowledgeService,
  createQiKnowledgeExtension,
  type ExtractedKnowledgeCandidate,
  type KnowledgeExtractor,
  type KnowledgeReviewer,
  type TriggerSource,
} from "@qi/knowledge";
import {
  DeterministicRuleConsolidator,
  QiMemoryService,
  createQiMemoryExtension,
} from "@qi/memory";

export interface DesktopBuiltinExtensionSpec {
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  readonly factory: ExtensionFactory;
}

export interface DesktopQiServices {
  readonly memory: QiMemoryService;
  readonly knowledge: QiKnowledgeService;
  readonly builtinExtensions: readonly DesktopBuiltinExtensionSpec[];
  dispose(): Promise<void>;
}

function createDesktopEmbeddingProvider(cacheDir: string): EmbeddingProvider {
  if (process.env.PI_APP_TEST_MODE || process.env.QI_EMBEDDING_BACKEND === "deterministic") {
    return new DeterministicTestEmbeddingProvider({ modelId: "qi-local-fallback-v1", dim: 384 });
  }
  const httpUrl = process.env.QI_EMBEDDING_URL?.trim();
  if (httpUrl) {
    const mode = process.env.QI_EMBEDDING_MODE === "ollama" ? "ollama" : "openai";
    const modelId = process.env.QI_EMBEDDING_MODEL?.trim() || "multilingual-e5-small";
    const dim = Number(process.env.QI_EMBEDDING_DIM || 384);
    return new CompatibleHttpEmbeddingProvider({
      baseUrl: httpUrl,
      mode,
      modelId,
      dim: Number.isFinite(dim) && dim > 0 ? dim : 384,
      apiKey: process.env.QI_EMBEDDING_API_KEY?.trim() || undefined,
    });
  }
  const sharedModelCache = path.join(os.homedir(), ".cache", "qi-models");
  const onnxRuntimePath = path.join(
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
  const hasCachedE5 =
    existsSync(path.join(sharedModelCache, "Xenova", "multilingual-e5-small")) &&
    existsSync(onnxRuntimePath);
  if (process.env.QI_EMBEDDING_BACKEND === "onnx" || hasCachedE5) {
    return new OnnxE5SmallEmbeddingProvider({
      cacheDir: hasCachedE5 ? sharedModelCache : cacheDir,
      localFilesOnly: process.env.QI_EMBEDDING_LOCAL_ONLY === "1" || hasCachedE5,
      remoteHost: process.env.QI_HF_ENDPOINT?.trim() || undefined,
    });
  }
  return new DeterministicTestEmbeddingProvider({ modelId: "qi-local-fallback-v1", dim: 384 });
}

function resolveLocalOllamaUrl(): string | null {
  if (process.env.PI_APP_TEST_MODE || process.env.QI_OLLAMA_DISABLE === "1") {
    return null;
  }
  const configured = process.env.QI_OLLAMA_URL?.trim();
  if (configured) return configured;
  if (existsSync(path.join(os.homedir(), ".ollama", "models"))) {
    return "http://127.0.0.1:11434";
  }
  return null;
}

function createDesktopDecisionEngine(): DecisionEngine {
  if (process.env.PI_APP_TEST_MODE) {
    return new ScriptedDecisionEngine();
  }
  const jevKey = process.env.QI_JEV_API_KEY?.trim();
  if (jevKey) {
    return new JevDecisionEngine({
      apiKey: jevKey,
      baseUrl: process.env.QI_JEV_BASE_URL?.trim() || undefined,
      model: process.env.QI_JEV_MODEL?.trim() || undefined,
    });
  }
  const ollamaUrl = resolveLocalOllamaUrl();
  if (ollamaUrl) {
    return new OllamaDecisionEngine({
      baseUrl: ollamaUrl,
      model: process.env.QI_OLLAMA_DECISION_MODEL?.trim() || "qwen2.5:1.5b",
    });
  }
  return new ScriptedDecisionEngine({
    onChoice: ({ options }) => ({
      choice: options.includes("normal_turn")
        ? "normal_turn"
        : options.includes("reject_local_trivia")
          ? "reject_local_trivia"
          : options[0],
      confidence: 0.5,
    }),
    onScore: ({ dimensions }) => ({
      scores: Object.fromEntries(dimensions.map((d) => [d.name, 0])),
    }),
  });
}

function createOptionalLlmClient(): TextCompletionClient | null {
  const llmUrl = process.env.QI_LLM_URL?.trim();
  if (llmUrl) {
    const baseUrl = llmUrl.replace(/\/+$/, "");
    const model = process.env.QI_LLM_MODEL?.trim() || "gpt-4o-mini";
    const apiKey = process.env.QI_LLM_API_KEY?.trim();
    return {
      async complete(req) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 20_000);
        try {
          const headers: Record<string, string> = { "Content-Type": "application/json" };
          if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
          const res = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              model,
              temperature: req.temperature ?? 0.1,
              max_tokens: req.maxTokens ?? 1200,
              messages: [
                { role: "system", content: req.systemPrompt },
                { role: "user", content: req.userPrompt },
              ],
            }),
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`QI LLM HTTP ${res.status}`);
          const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
          return data.choices?.[0]?.message?.content ?? "";
        } finally {
          clearTimeout(timer);
        }
      },
    };
  }
  const ollamaUrl = resolveLocalOllamaUrl();
  if (ollamaUrl) {
    const baseUrl = ollamaUrl.replace(/\/+$/, "");
    const model = process.env.QI_OLLAMA_EXTRACT_MODEL?.trim() || process.env.QI_OLLAMA_DECISION_MODEL?.trim() || "qwen2.5:1.5b";
    return {
      async complete(req) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 20_000);
        try {
          const res = await fetch(`${baseUrl}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model,
              stream: false,
              format: "json",
              options: { temperature: req.temperature ?? 0.1 },
              messages: [
                { role: "system", content: req.systemPrompt },
                { role: "user", content: req.userPrompt },
              ],
            }),
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`Ollama extract HTTP ${res.status}`);
          const data = (await res.json()) as { message?: { content?: string } };
          return data.message?.content ?? "";
        } finally {
          clearTimeout(timer);
        }
      },
    };
  }
  return null;
}

class StructuredFallbackKnowledgeExtractor implements KnowledgeExtractor {
  async extract(input: {
    readonly rawText: string;
    readonly sourceTrigger: TriggerSource;
    readonly sessionId: string;
  }): Promise<readonly ExtractedKnowledgeCandidate[]> {
    const clean = input.rawText.replace(/\s+/g, " ").trim();
    if (clean.length < 40) return [];
    const kind = input.sourceTrigger === "explicit_user_correction" ? "fact" : "experience";
    const title = clean.slice(0, 72);
    const summary = clean.slice(0, 180);
    const prefix =
      kind === "fact"
        ? "Verified user-corrected fact captured from session interaction: "
        : "Verified reusable cross-session experience captured via Dreaming: ";
    const suffix =
      " Validate applicability against current workspace constraints before applying this guidance in future sessions.";
    let body = `${prefix}${clean}${suffix}`;
    if (body.length < 200) {
      body = `${body} Recorded trigger=${input.sourceTrigger} with full raw provenance preserved for leaf verification.`;
    }
    if (body.length > 800) {
      body = body.slice(0, 797).trimEnd() + "...";
    }
    return [{ kind, title, summary, body }];
  }
}

export function createDesktopQiServices(userDataDir: string): DesktopQiServices {
  const qiDir = path.join(userDataDir, "qi");
  const embedder = createDesktopEmbeddingProvider(path.join(qiDir, "models"));
  const decisionEngine = createDesktopDecisionEngine();
  const llmClient = createOptionalLlmClient();

  const memory = new QiMemoryService({
    dbPath: path.join(qiDir, "memory.db"),
    embedder,
    consolidator: new DeterministicRuleConsolidator(),
    allowVectorSpaceMismatch: true,
  });

  const memMeta = memory.getVectorMeta();
  if (memMeta.modelId !== embedder.modelId || memMeta.dim !== embedder.dim) {
    void calibrateThreshold(embedder)
      .then((cal) => memory.reindex(embedder, cal.recommendedThreshold, "auto-reindex-v1"))
      .catch((error: unknown) => {
        console.error("[qi-memory] background reindex on model switch failed:", error);
      });
  }

  const extractor: KnowledgeExtractor = llmClient
    ? new LlmKnowledgeExtractor(llmClient)
    : new StructuredFallbackKnowledgeExtractor();
  const reviewer: KnowledgeReviewer = llmClient
    ? new LlmKnowledgeReviewer(llmClient)
    : new HeuristicKnowledgeReviewer();

  const knowledge = new QiKnowledgeService({
    dbPath: path.join(qiDir, "knowledge.db"),
    embedder,
    decisionEngine,
    extractor,
    reviewer,
  });

  const memoryExtension: DesktopBuiltinExtensionSpec = {
    name: "qi-memory",
    displayName: "qi Memory",
    description: "Single-session lossless Small-to-Big context memory for qi",
    factory: createQiMemoryExtension(memory, {
      onError: (stage, error) => {
        console.error(`[qi-memory] ${stage} failed:`, error);
      },
    }),
  };

  const knowledgeExtension: DesktopBuiltinExtensionSpec = {
    name: "qi-knowledge",
    displayName: "qi Knowledge",
    description: "Cross-session RSI knowledge graph with subgraph-only retrieval for qi",
    factory: createQiKnowledgeExtension(knowledge, {
      onError: (stage, error) => {
        console.error(`[qi-knowledge] ${stage} failed:`, error);
      },
    }),
  };

  let disposed = false;
  return {
    memory,
    knowledge,
    builtinExtensions: [memoryExtension, knowledgeExtension],
    async dispose() {
      if (disposed) return;
      disposed = true;
      await Promise.allSettled([memory.close(), knowledge.close()]);
    },
  };
}
