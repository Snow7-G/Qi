// P-0001, D-0001, F-0003
import { extractStrictJson, type TextCompletionClient } from "@qi/local-ai";
import type {
  ExtractedKnowledgeCandidate,
  KnowledgeExtractor,
  KnowledgeKind,
  KnowledgeReviewResult,
  KnowledgeReviewer,
  ProposedEdge,
  ReviewCandidateNode,
  ReviewRelationType,
  TriggerSource,
} from "./types.js";

const VALID_KINDS = new Set<KnowledgeKind>(["fact", "experience"]);
const VALID_RELATIONS = new Set<ReviewRelationType>([
  "DUPLICATE",
  "SUPERSEDES",
  "CONFLICTS_WITH",
  "REFINES",
  "COMPLEMENTS",
  "NONE",
]);

function parseExtractedCandidates(raw: string): ExtractedKnowledgeCandidate[] {
  const res = extractStrictJson(raw);
  if (!res.ok) return [];
  const parsed = res.value;
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : [];
  const valid: ExtractedKnowledgeCandidate[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.kind !== "string" || !VALID_KINDS.has(rec.kind as KnowledgeKind)) continue;
    if (typeof rec.title !== "string" || typeof rec.summary !== "string" || typeof rec.body !== "string") {
      continue;
    }
    valid.push({
      kind: rec.kind as KnowledgeKind,
      title: rec.title.trim(),
      summary: rec.summary.trim(),
      body: rec.body.trim(),
      validFrom: typeof rec.validFrom === "number" && Number.isFinite(rec.validFrom) ? rec.validFrom : undefined,
    });
  }
  return valid;
}

function parseReviewResult(raw: string): KnowledgeReviewResult {
  const res = extractStrictJson(raw);
  if (!res.ok) return { relations: [] };
  const parsed = res.value;
  if (!parsed || typeof parsed !== "object") return { relations: [] };
  const rec = parsed as Record<string, unknown>;
  const rawRelations = Array.isArray(rec.relations) ? rec.relations : [];
  const relations: ProposedEdge[] = [];
  for (const item of rawRelations) {
    if (!item || typeof item !== "object") continue;
    const edge = item as Record<string, unknown>;
    if (typeof edge.relation !== "string" || !VALID_RELATIONS.has(edge.relation as ReviewRelationType)) {
      continue;
    }
    relations.push({
      relation: edge.relation as ReviewRelationType,
      targetNodeId: typeof edge.targetNodeId === "string" ? edge.targetNodeId.trim() : undefined,
      reason: typeof edge.reason === "string" ? edge.reason.trim() : undefined,
    });
  }
  return {
    generalizedTitle: typeof rec.generalizedTitle === "string" ? rec.generalizedTitle.trim() : undefined,
    generalizedSummary: typeof rec.generalizedSummary === "string" ? rec.generalizedSummary.trim() : undefined,
    generalizedBody: typeof rec.generalizedBody === "string" ? rec.generalizedBody.trim() : undefined,
    validFrom: typeof rec.validFrom === "number" && Number.isFinite(rec.validFrom) ? rec.validFrom : undefined,
    relations,
  };
}

export class LlmKnowledgeExtractor implements KnowledgeExtractor {
  constructor(private readonly llm: TextCompletionClient) {}

  async extract(input: {
    readonly rawText: string;
    readonly sourceTrigger: TriggerSource;
    readonly sessionId: string;
  }): Promise<readonly ExtractedKnowledgeCandidate[]> {
    const systemPrompt = [
      "Extract ONLY high-value, verified, reusable knowledge items from the transcript.",
      "Prefer returning an empty array [] over noisy, chitchat, or uncertain items.",
      "Each item must be either kind='fact' or kind='experience', with a self-contained body (60-800 chars) preserving exact parameters and verification outcome.",
      'Return JSON: {"items":[{"kind":"fact|experience","title":"...","summary":"...","body":"..."}]}',
    ].join("\n");
    const response = await this.llm.complete({
      systemPrompt,
      userPrompt: `Trigger: ${input.sourceTrigger}\nTranscript:\n${input.rawText}`,
      temperature: 0.1,
    });
    return parseExtractedCandidates(response);
  }
}

export class LlmKnowledgeReviewer implements KnowledgeReviewer {
  constructor(private readonly llm: TextCompletionClient) {}

  async review(input: {
    readonly candidate: {
      readonly id: string;
      readonly kind: KnowledgeKind;
      readonly title: string;
      readonly summary: string;
      readonly body: string;
      readonly validFrom: number;
      readonly sourceTrigger: TriggerSource;
    };
    readonly existingCandidates: readonly ReviewCandidateNode[];
  }): Promise<KnowledgeReviewResult> {
    const existingText =
      input.existingCandidates.length === 0
        ? "(none)"
        : input.existingCandidates
            .map(
              (c) =>
                `- id=${c.id} kind=${c.kind} state=${c.state} sim=${c.similarity.toFixed(3)} title=${c.title} summary=${c.summary}`,
            )
            .join("\n");
    const systemPrompt = [
      "De-contextualize the candidate knowledge item for cross-session reuse and classify its relation to ONLY the listed existing candidate UUIDs.",
      "Allowed relations: DUPLICATE, SUPERSEDES, CONFLICTS_WITH, REFINES, COMPLEMENTS, NONE.",
      'Return JSON: {"generalizedTitle":"...","generalizedSummary":"...","generalizedBody":"...","relations":[{"relation":"...","targetNodeId":"...","reason":"..."}]}',
    ].join("\n");
    const response = await this.llm.complete({
      systemPrompt,
      userPrompt: `Candidate: kind=${input.candidate.kind} title=${input.candidate.title}\nsummary=${input.candidate.summary}\nbody=${input.candidate.body}\nExisting candidates:\n${existingText}`,
      temperature: 0.1,
    });
    return parseReviewResult(response);
  }
}

export class ScriptedKnowledgeExtractor implements KnowledgeExtractor {
  constructor(
    private readonly handler: (input: {
      readonly rawText: string;
      readonly sourceTrigger: TriggerSource;
      readonly sessionId: string;
    }) => readonly ExtractedKnowledgeCandidate[] | Promise<readonly ExtractedKnowledgeCandidate[]>,
  ) {}

  async extract(input: {
    readonly rawText: string;
    readonly sourceTrigger: TriggerSource;
    readonly sessionId: string;
  }): Promise<readonly ExtractedKnowledgeCandidate[]> {
    return this.handler(input);
  }
}

export class ScriptedKnowledgeReviewer implements KnowledgeReviewer {
  constructor(
    private readonly handler: (input: {
      readonly candidate: {
        readonly id: string;
        readonly kind: KnowledgeKind;
        readonly title: string;
        readonly summary: string;
        readonly body: string;
        readonly validFrom: number;
        readonly sourceTrigger: TriggerSource;
      };
      readonly existingCandidates: readonly ReviewCandidateNode[];
    }) => KnowledgeReviewResult | Promise<KnowledgeReviewResult>,
  ) {}

  async review(input: {
    readonly candidate: {
      readonly id: string;
      readonly kind: KnowledgeKind;
      readonly title: string;
      readonly summary: string;
      readonly body: string;
      readonly validFrom: number;
      readonly sourceTrigger: TriggerSource;
    };
    readonly existingCandidates: readonly ReviewCandidateNode[];
  }): Promise<KnowledgeReviewResult> {
    return this.handler(input);
  }
}

export class HeuristicKnowledgeExtractor implements KnowledgeExtractor {
  async extract(): Promise<readonly ExtractedKnowledgeCandidate[]> {
    return [];
  }
}

export class HeuristicKnowledgeReviewer implements KnowledgeReviewer {
  async review(input: {
    readonly candidate: {
      readonly id: string;
      readonly kind: KnowledgeKind;
      readonly title: string;
      readonly summary: string;
      readonly body: string;
      readonly validFrom: number;
      readonly sourceTrigger: TriggerSource;
    };
    readonly existingCandidates: readonly ReviewCandidateNode[];
  }): Promise<KnowledgeReviewResult> {
    const top = input.existingCandidates[0];
    if (top && top.similarity >= 0.94 && top.kind === input.candidate.kind) {
      return {
        relations: [{ relation: "DUPLICATE", targetNodeId: top.id, reason: "high_cosine_duplicate" }],
      };
    }
    return { relations: [{ relation: "NONE" }] };
  }
}
