// P-0001, D-0001, F-0004
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DeterministicTestEmbeddingProvider,
  ScriptedDecisionEngine,
  calibrateThreshold,
  createFixedClock,
} from "@qi/local-ai";
import { DeterministicRuleConsolidator, QiMemoryService } from "@qi/memory";
import {
  QiKnowledgeService,
  ScriptedKnowledgeExtractor,
  ScriptedKnowledgeReviewer,
} from "@qi/knowledge";
import { buildKnowledgeBody, formatMetricsLine } from "../dist/index.js";

const DISTRACTOR_QUERIES: readonly string[] = [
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
  "calligraphy fountain pen nib flex pressure",
  "beekeeping winter hive insulation ventilation",
  "pottery wheel centering clay moisture balance",
  "sailing tacking upwind telltale trim guide",
  "birdwatching migratory shorebirds coastal marsh",
  "scuba diving buoyancy control weight distribution",
  "knitwear wool sweater blocking drying flat",
  "homemade kimchi napa cabbage salting ratio",
  "vintage film camera exposure sunny sixteen",
  "archery recurve bow brace height tuning",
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
];

describe("S1: Calibration & Zero False-Injection", () => {
  it("calibrates cleanly across orthogonal and E5-like compressed spaces with 0.0% false injection over >=50 distractors", async () => {
    const orthoEmbedder = new DeterministicTestEmbeddingProvider({ modelId: "ortho-v1", dim: 384, anisotropyFloor: 0 });
    const e5LikeEmbedder = new DeterministicTestEmbeddingProvider({ modelId: "e5-like-v1", dim: 384, anisotropyFloor: 0.72 });

    const orthoCal = await calibrateThreshold(orthoEmbedder);
    const e5Cal = await calibrateThreshold(e5LikeEmbedder);

    assert.equal(orthoCal.separable, true);
    assert.equal(e5Cal.separable, true);
    assert.ok(e5Cal.negativeP95 > orthoCal.negativeP95 + 0.4);
    assert.ok(e5Cal.recommendedThreshold > orthoCal.recommendedThreshold + 0.2);

    const clock = createFixedClock(1_700_000_000_000);
    const memory = new QiMemoryService({
      dbPath: ":memory:",
      embedder: e5LikeEmbedder,
      consolidator: new DeterministicRuleConsolidator(),
      clock,
      defaultThreshold: e5Cal.recommendedThreshold,
    });
    await memory.ingestTurns("sess-s1", [
      {
        turnIndex: 1,
        role: "user",
        content: "We configured PostgreSQL max_connections=20 on port 5439 with SSL verify-full.",
      },
      {
        turnIndex: 2,
        role: "assistant",
        content: "Confirmed SDKROOT=MacOSX26.5.sdk fixes xcrun swiftc Electron packaging builds.",
      },
      {
        turnIndex: 3,
        role: "user",
        content: "Set Redis cluster timeout to 1500ms and enable WAL mode for local SQLite.",
      },
    ]);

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
    const extractor = new ScriptedKnowledgeExtractor(() => [
      {
        kind: "fact",
        title: "Electron macOS Swift SDK override",
        summary: "Set SDKROOT=MacOSX26.5.sdk when xcrun swiftc hits MacOSX27.0.sdk mismatch.",
        body: buildKnowledgeBody("Electron macOS build", "export SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk"),
      },
    ]);
    const reviewer = new ScriptedKnowledgeReviewer(() => ({ relations: [{ relation: "NONE" }] }));
    const knowledge = new QiKnowledgeService({
      embedder: e5LikeEmbedder,
      decisionEngine,
      extractor,
      reviewer,
      clock,
      calibratedThreshold: e5Cal.recommendedThreshold,
    });
    await knowledge.precipitateDirect(
      {
        sessionId: "sess-seed",
        turnRef: "t1",
        userText: "Electron macOS packaging xcrun swiftc SDK 27.0 mismatch fixed by SDKROOT=MacOSX26.5.sdk",
        assistantText: "Verified clean packaging output.",
      },
      "human_approval",
    );
    await knowledge.mountSessionSubgraph("sess-s1", "Electron macOS packaging xcrun swiftc SDKROOT");

    let memFalsePositives = 0;
    let knowFalsePositives = 0;
    for (const q of DISTRACTOR_QUERIES) {
      const mRes = await memory.recall("sess-s1", q, { activeWindowMinTurn: 10 });
      if (mRes.markdown.length > 0) memFalsePositives += 1;
      const kRes = await knowledge.retrieveFromSubgraph("sess-s1", q);
      if (kRes.markdown.length > 0) knowFalsePositives += 1;
    }

    const memPos = await memory.recall("sess-s1", "PostgreSQL max_connections port 5439 SSL", {
      activeWindowMinTurn: 10,
    });
    const knowPos = await knowledge.retrieveFromSubgraph(
      "sess-s1",
      "Electron macOS xcrun swiftc SDKROOT=MacOSX26.5.sdk",
    );

    assert.equal(memFalsePositives, 0);
    assert.equal(knowFalsePositives, 0);
    assert.ok(memPos.entries.length >= 1);
    assert.ok(knowPos.matchedNodeIds.length >= 1);

    console.log(
      formatMetricsLine({
        suite: "S1",
        metrics: {
          distractors: DISTRACTOR_QUERIES.length,
          orthoThreshold: orthoCal.recommendedThreshold,
          e5Threshold: e5Cal.recommendedThreshold,
          memoryFalsePositiveRate: memFalsePositives / DISTRACTOR_QUERIES.length,
          knowledgeFalsePositiveRate: knowFalsePositives / DISTRACTOR_QUERIES.length,
          positiveRecallHits: memPos.entries.length + knowPos.matchedNodeIds.length,
        },
      }),
    );

    await memory.close();
    await knowledge.close();
  });
});
