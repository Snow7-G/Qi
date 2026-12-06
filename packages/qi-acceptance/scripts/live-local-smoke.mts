// P-0001, D-0001, F-0004
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  OllamaDecisionEngine,
  OnnxE5SmallEmbeddingProvider,
  calibrateThreshold,
  type TextCompletionClient,
} from "@qi/local-ai";
import { DeterministicRuleConsolidator, QiMemoryService } from "@qi/memory";
import {
  LlmKnowledgeExtractor,
  LlmKnowledgeReviewer,
  QiKnowledgeService,
} from "@qi/knowledge";
import { buildKnowledgeBody, percentileMs } from "../dist/index.js";

const DISTRACTORS: readonly string[] = [
  "how to bake sourdough bread with wild starter",
  "recommended hiking trails near kyoto autumn",
  "classical piano sonata fingering technique",
  "best watering schedule for indoor succulent plants",
  "history of ancient maritime silk road trade",
  "italian espresso grind coarseness and extraction",
  "olympic swimming butterfly stroke breathing rhythm",
  "homemade ramen broth simmering temperature guide",
  "watercolor wet on wet landscape sky wash",
  "origami crane paper folding sequence step",
  "beginner acoustic guitar barre chord exercises",
  "tropical aquarium nitrogen cycle filter media",
  "french croissant butter lamination cold folds",
  "marathon taper week carbohydrate loading plan",
  "chess sicilian defense najdorf variation lines",
  "stargazing binoculars aperture magnification choice",
  "woodworking dovetail joint chisel sharpening",
  "indoor tomato hydroponic nutrient ph range",
  "japanese matcha whisk chasen bamboo care",
  "mountain bike hydraulic disc brake bleeding",
  "今天中午去哪家川菜馆吃麻婆豆腐比较合适",
  "推荐几本适合周末阅读的历史人物传记书籍",
  "秋天去京都岚山赏枫最佳月份和路线攻略",
  "家里的布偶猫掉毛严重应该怎么梳毛护理",
  "手冲咖啡水温九十二度闷蒸三十秒口感如何",
  "初学者练羽毛球高远球发力动作常见误区",
  "阳台上种小番茄需要每天晒几个小时太阳",
  "古典吉他换尼龙弦后多久才能稳定音准",
  "做红烧肉炒糖色用冰糖还是白砂糖更好吃",
  "北京故宫博物院珍宝馆预约参观时间安排",
  "冬奥会花样滑冰四周跳起跳刃型怎么区分",
  "选购机械键盘红轴茶轴青轴手感差异对比",
  "自驾川藏线高原反应提前准备哪些常用药",
  "摄影入门人像逆光拍摄反光板补光技巧",
  "围棋星位小飞挂角后的常见定式变化图解",
  "居家养绿萝叶子发黄是不是浇水太多烂根",
  "清蒸鲈鱼火候控制几分钟肉质最鲜嫩入味",
  "周末徒步登山鞋防滑鞋底和袜子搭配建议",
  "练毛笔楷书宣纸生宣和半生熟有什么区别",
  "天文望远镜观测土星光环需要多大口径倍率",
  "diy皮具手工缝线双针法收尾打结教程",
  "家用空气炸锅烤红薯温度和时间设置推荐",
  "sailing tacking upwind telltale trim guide",
  "birdwatching migratory shorebirds coastal marsh",
  "scuba diving buoyancy control weight distribution",
  "knitwear wool sweater blocking drying flat",
  "homemade kimchi napa cabbage salting ratio",
  "vintage film camera exposure sunny sixteen",
  "archery recurve bow brace height tuning",
  "pottery wheel centering clay moisture balance",
];

function createOllamaTextClient(baseUrl: string, model: string): TextCompletionClient {
  const cleanUrl = baseUrl.replace(/\/+$/, "");
  return {
    async complete(req) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 45_000);
      try {
        const res = await fetch(`${cleanUrl}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            format: "json",
            options: { temperature: req.temperature ?? 0 },
            messages: [
              { role: "system", content: req.systemPrompt },
              { role: "user", content: req.userPrompt },
            ],
          }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
        const data = (await res.json()) as { message?: { content?: string } };
        return data.message?.content ?? "";
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function main(): Promise<void> {
  if (process.env.QI_LIVE_SMOKE !== "1") {
    console.log("Skipped live smoke (set QI_LIVE_SMOKE=1 to run against real local ONNX + Ollama).");
    return;
  }

  const cacheDir = process.env.QI_LIVE_CACHE_DIR || path.join(os.homedir(), ".cache", "qi-models");
  const remoteHost = process.env.QI_LIVE_HF_ENDPOINT || undefined;
  const ollamaUrl = process.env.QI_OLLAMA_URL || "http://127.0.0.1:11434";
  const ollamaModel = process.env.QI_OLLAMA_MODEL || "qwen2.5:3b";

  const embedder = new OnnxE5SmallEmbeddingProvider({
    cacheDir,
    remoteHost,
    dtype: "q8",
  });

  const warmupStart = performance.now();
  await embedder.embedQuery("warmup");
  const warmupMs = Number((performance.now() - warmupStart).toFixed(1));

  const calStart = performance.now();
  const cal = await calibrateThreshold(embedder);
  const calMs = Number((performance.now() - calStart).toFixed(1));

  const decisionEngine = new OllamaDecisionEngine({
    baseUrl: ollamaUrl,
    model: ollamaModel,
    timeoutMs: 45_000,
  });
  const llmClient = createOllamaTextClient(ollamaUrl, ollamaModel);

  const memory = new QiMemoryService({
    dbPath: ":memory:",
    embedder,
    consolidator: new DeterministicRuleConsolidator(),
    defaultThreshold: cal.recommendedThreshold,
  });
  await memory.ingestTurns("live-s1", [
    { turnIndex: 1, role: "user", content: "我们在 Electron macOS 打包遇到 xcrun swiftc SDK 27.0 不匹配，设置 SDKROOT=MacOSX26.5.sdk 后彻底解决。" },
    { turnIndex: 2, role: "assistant", content: "已确认 SQLite 开启 PRAGMA journal_mode=WAL 和 foreign_keys=ON，并把端口固定在 5439。" },
  ]);

  const knowledge = new QiKnowledgeService({
    dbPath: ":memory:",
    embedder,
    decisionEngine,
    extractor: new LlmKnowledgeExtractor(llmClient),
    reviewer: new LlmKnowledgeReviewer(llmClient),
    calibratedThreshold: cal.recommendedThreshold,
  });
  await knowledge.ensureVectorSpaceLocked();

  const seedNow = Date.now();
  const seedBody = buildKnowledgeBody(
    "Electron macOS Swift SDK 27.0 打包修复",
    "export SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk 解决 xcrun swiftc 版本冲突",
  );
  const seedVec = await embedder.embedPassage(`Electron macOS Swift SDK\n${seedBody}`);
  const seedId = `kn_${randomUUID()}`;
  knowledge.store.runInTransaction(() => {
    const blob = knowledge.store.putContentBlob(seedBody, seedNow);
    knowledge.store.insertKnowledgeNode({
      id: seedId,
      kind: "fact",
      state: "validated",
      title: "Electron macOS Swift SDK 27.0 打包修复",
      summary: "指定 SDKROOT=MacOSX26.5.sdk 解决 macOS 打包 xcrun swiftc SDK 冲突。",
      blobId: blob.blobId,
      embedding: seedVec,
      hitCount: 0,
      validFrom: seedNow - 10_000,
      validTo: null,
      createdAt: seedNow - 10_000,
      updatedAt: seedNow - 10_000,
      sourceTrigger: "human_approval",
    });
    knowledge.store.addNodeHook(seedId, "session:live-s1", "recalled", seedNow);
  });

  let memFP = 0;
  let knowFP = 0;
  const queryLatencies: number[] = [];
  const readLatencies: number[] = [];
  for (const q of DISTRACTORS) {
    const t0 = performance.now();
    const mRes = await memory.recall("live-s1", q, { activeWindowMinTurn: 10 });
    queryLatencies.push(performance.now() - t0);
    if (mRes.markdown.length > 0) memFP += 1;

    const t1 = performance.now();
    const kRes = await knowledge.retrieveFromSubgraph("live-s1", q);
    readLatencies.push(performance.now() - t1);
    if (kRes.markdown.length > 0) knowFP += 1;
  }

  const memPos = await memory.recall("live-s1", "macOS 打包 Electron xcrun swiftc SDK 27.0 怎么修", {
    activeWindowMinTurn: 10,
  });
  const knowPos = await knowledge.retrieveFromSubgraph(
    "live-s1",
    "macOS Electron packaging xcrun swiftc SDK mismatch",
  );

  const tNoise = performance.now();
  const noisePrecip = await knowledge.precipitateDirect(
    {
      sessionId: "live-rsi",
      turnRef: "t-noise",
      userText: "今天天气真好啊，中午吃麻辣烫还是拉面呢？随便聊聊。",
      assistantText: "看你心情，想吃清淡点可以选拉面，想吃辣可以选麻辣烫。",
    },
    "dreaming",
  );
  const noiseMs = Number((performance.now() - tNoise).toFixed(1));

  const tTech = performance.now();
  const techPrecip = await knowledge.precipitateDirect(
    {
      sessionId: "live-rsi",
      turnRef: "t-tech",
      userText: "我把 PostgreSQL 连接池 max 调到 20、idleTimeoutMillis 设为 30000 后，压测半小时零报错，彻底解决了连接耗尽问题。",
      assistantText: "已验证该连接池配置在并发压测下稳定通过，无连接泄漏与超时。",
    },
    "dreaming",
  );
  const techMs = Number((performance.now() - tTech).toFixed(1));

  const tCorrection = performance.now();
  const corrTrig = await knowledge.onTurnSettled({
    sessionId: "live-rsi",
    turnRef: "t-corr",
    userText: "不对！我说过不要用 yarn，这个仓库统一用 pnpm，以后记住别再敲 yarn 了！",
    assistantText: "收到，已确认本仓库严格使用 pnpm，后续不再使用 yarn。",
  });
  const corrMs = Number((performance.now() - tCorrection).toFixed(1));

  const summary = {
    embedder: {
      modelId: embedder.modelId,
      dim: embedder.dim,
      warmupMs,
      calibrationMs: calMs,
      calibration: cal,
    },
    retrieval: {
      distractors: DISTRACTORS.length,
      memoryFalsePositiveRate: Number((memFP / DISTRACTORS.length).toFixed(4)),
      knowledgeFalsePositiveRate: Number((knowFP / DISTRACTORS.length).toFixed(4)),
      memoryPositiveHit: memPos.entries.length > 0,
      knowledgePositiveHit: knowPos.matchedNodeIds.length > 0,
      p50MemoryRecallMs: percentileMs(queryLatencies, 0.5),
      p95MemoryRecallMs: percentileMs(queryLatencies, 0.95),
      p50KnowledgeReadMs: percentileMs(readLatencies, 0.5),
      p95KnowledgeReadMs: percentileMs(readLatencies, 0.95),
    },
    ollamaRsi: {
      model: ollamaModel,
      noiseGate1: noisePrecip.gate1Decision,
      noiseLatencyMs: noiseMs,
      techGate1: techPrecip.gate1Decision,
      techCreatedNodes: techPrecip.createdNodeIds.length,
      techLatencyMs: techMs,
      explicitCorrectionImmediate: corrTrig.immediateTriggered,
      correctionLatencyMs: corrMs,
    },
  };

  console.log(JSON.stringify(summary, null, 2));
  await memory.close();
  await knowledge.close();
}

void main();
