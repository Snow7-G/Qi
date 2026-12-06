// P-0001, D-0001, F-0002
import { extractStrictJson, type TextCompletionClient } from "@qi/local-ai";
import type { MemoryConsolidator, MemoryConsolidatorInput, MemoryConsolidationProposal } from "./types.js";

export class LlmMemoryConsolidator implements MemoryConsolidator {
  constructor(private readonly client: TextCompletionClient) {}

  async consolidate(input: MemoryConsolidatorInput): Promise<unknown> {
    const raw = await this.client.complete({
      systemPrompt:
        'You maintain a single-session lossless memory ledger. Return strict JSON array of operations: [{"action":"ADD"|"UPDATE"|"DELETE"|"NOOP","targetItemId":"...","summary":"concise retrieval summary preserving exact identifiers","sourceExcerptIds":["ex_..."]}]. Never fabricate targetItemId.',
      userPrompt: JSON.stringify({
        existingCandidates: input.existingCandidates,
        incomingExcerpts: input.incomingExcerpts.map((e) => ({
          excerptId: e.excerptId,
          turnIndex: e.turnIndex,
          role: e.role,
          content: e.content.slice(0, 1600),
        })),
      }),
      temperature: 0,
      maxTokens: 1200,
    });
    const parsed = extractStrictJson(raw);
    return parsed.ok ? parsed.value : raw;
  }
}

export class DeterministicRuleConsolidator implements MemoryConsolidator {
  async consolidate(input: MemoryConsolidatorInput): Promise<MemoryConsolidationProposal[]> {
    const nonTool = input.incomingExcerpts.filter((e) => !e.isToolOutput && e.content.trim().length > 0);
    const chosen = nonTool.length > 0 ? nonTool : input.incomingExcerpts;
    if (chosen.length === 0) return [{ action: "NOOP" }];
    const joined = chosen
      .map((e) => `${e.role}: ${e.content.replace(/\s+/g, " ").trim().slice(0, 220)}`)
      .join(" | ")
      .slice(0, 320);
    const topExisting = input.existingCandidates[0];
    if (topExisting && topExisting.similarity >= 0.92) {
      return [
        {
          action: "UPDATE",
          targetItemId: topExisting.itemId,
          summary: joined,
          sourceExcerptIds: input.incomingExcerpts.map((e) => e.excerptId),
        },
      ];
    }
    return [
      {
        action: "ADD",
        summary: joined,
        sourceExcerptIds: input.incomingExcerpts.map((e) => e.excerptId),
      },
    ];
  }
}

export class ScriptedMemoryConsolidator implements MemoryConsolidator {
  public callCount = 0;

  constructor(private readonly handler: (input: MemoryConsolidatorInput) => unknown | Promise<unknown>) {}

  async consolidate(input: MemoryConsolidatorInput): Promise<unknown> {
    this.callCount += 1;
    return this.handler(input);
  }
}
