// P-0001, D-0001, F-0002
import type { ExtensionAPI, ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { withTimeout } from "@qi/local-ai";
import type { QiMemoryService } from "./service.js";
import type { ExcerptRole, RawExcerptInput } from "./types.js";

export interface QiMemoryExtensionOptions {
  readonly recallTimeoutMs?: number;
  readonly slidingWindowTurns?: number;
  readonly maxInjectionTokens?: number;
  readonly topK?: number;
  readonly resolveSessionId?: (ctx: ExtensionContext) => string;
  readonly onError?: (stage: string, error: unknown) => void;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function mapRole(role: unknown): ExcerptRole {
  if (role === "user") return "user";
  if (role === "tool" || role === "toolResult") return "tool";
  return "assistant";
}

function collectContextEdits(entries: readonly unknown[]): Map<string, { readonly replacement: null | { readonly content?: unknown } }> {
  const edits = new Map<string, { readonly replacement: null | { readonly content?: unknown } }>();
  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as { type?: unknown; targetId?: unknown; replacement?: unknown };
    if (entry.type !== "context_edit" || typeof entry.targetId !== "string") continue;
    if (entry.replacement === null) {
      edits.set(entry.targetId, { replacement: null });
    } else if (entry.replacement && typeof entry.replacement === "object") {
      edits.set(entry.targetId, { replacement: entry.replacement as { readonly content?: unknown } });
    }
  }
  return edits;
}

function extractExcerptsFromEntries(
  entries: readonly unknown[],
  edits: ReadonlyMap<string, { readonly replacement: null | { readonly content?: unknown } }>,
  turnOffset = 0,
): RawExcerptInput[] {
  const out: RawExcerptInput[] = [];
  let turnIndex = turnOffset;
  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as { id?: string; type?: string; message?: { role?: unknown; content?: unknown } };
    if (entry.type !== "message" || !entry.message) continue;
    const role = mapRole(entry.message.role);
    if (role === "user") turnIndex += 1;
    const edit = typeof entry.id === "string" ? edits.get(entry.id) : undefined;
    if (edit && edit.replacement === null) continue;
    const effectiveContent = edit && edit.replacement ? edit.replacement.content : entry.message.content;
    const text = extractTextFromContent(effectiveContent).trim();
    if (!text) continue;
    out.push({
      turnIndex: Math.max(1, turnIndex),
      role,
      content: text,
      isToolOutput: role === "tool",
      entryId: typeof entry.id === "string" ? entry.id : undefined,
    });
  }
  return out;
}

function defaultResolveSessionId(ctx: ExtensionContext): string {
  const sessionFile = typeof ctx.sessionManager.getSessionFile === "function" ? ctx.sessionManager.getSessionFile() : undefined;
  if (sessionFile) return sessionFile;
  const cwd = typeof ctx.cwd === "string" && ctx.cwd.trim() ? ctx.cwd.trim() : "";
  const id = ctx.sessionManager.getSessionId();
  return cwd ? `${cwd}::${id}` : id;
}

export function createQiMemoryExtension(
  service: QiMemoryService,
  options: QiMemoryExtensionOptions = {},
): ExtensionFactory {
  const recallTimeoutMs = options.recallTimeoutMs ?? 280;
  const slidingWindowTurns = options.slidingWindowTurns ?? 6;
  const resolveSessionId = options.resolveSessionId ?? defaultResolveSessionId;
  const reportError = options.onError ?? (() => undefined);

  return (pi: ExtensionAPI) => {
    pi.on("before_agent_start", async (event, ctx) => {
      if (event.messageType !== "user" || !event.prompt.trim()) return;
      try {
        const sessionId = resolveSessionId(ctx);
        const branch = ctx.sessionManager.getBranch();
        const userTurns = branch.filter(
          (entry) => entry.type === "message" && entry.message.role === "user",
        ).length;
        const activeWindowMinTurn = Math.max(1, userTurns - slidingWindowTurns + 1);
        const recalled = await withTimeout(
          service.recall(sessionId, event.prompt, {
            topK: options.topK,
            maxInjectionTokens: options.maxInjectionTokens,
            activeWindowMinTurn,
          }),
          recallTimeoutMs,
          "qi-memory.before_agent_start",
        );
        if (recalled.markdown) {
          event.systemPromptOptions.sections.qi_memory = recalled.markdown;
        } else {
          delete event.systemPromptOptions.sections.qi_memory;
        }
      } catch (error) {
        reportError("before_agent_start", error);
      }
    });

    pi.on("session_before_compact", async (event, ctx) => {
      try {
        const sessionId = resolveSessionId(ctx);
        const firstKeptId = event.preparation.firstKeptEntryId;
        const cutIdx = event.branchEntries.findIndex((e) => e.id === firstKeptId);
        const prefix = cutIdx > 0 ? event.branchEntries.slice(0, cutIdx) : event.branchEntries;
        let lastCompactionIdx = -1;
        for (let i = prefix.length - 1; i >= 0; i -= 1) {
          if ((prefix[i] as { type?: unknown }).type === "compaction") {
            lastCompactionIdx = i;
            break;
          }
        }
        const turnOffset = prefix
          .slice(0, lastCompactionIdx + 1)
          .filter((e) => e.type === "message" && e.message.role === "user").length;
        const toConsolidate = lastCompactionIdx >= 0 ? prefix.slice(lastCompactionIdx + 1) : prefix;
        const edits = collectContextEdits(event.branchEntries);
        const excerpts = extractExcerptsFromEntries(toConsolidate, edits, turnOffset);
        if (excerpts.length === 0) return;
        await service.ingestTurns(sessionId, excerpts);
        const summary = service.buildCompactionSummary(sessionId);
        if (!summary) return;
        return {
          compaction: {
            summary,
            firstKeptEntryId: firstKeptId,
            tokensBefore: event.preparation.tokensBefore,
            details: { source: "qi-memory", itemCount: service.getActiveItems(sessionId).length },
          },
        };
      } catch (error) {
        reportError("session_before_compact", error);
        return;
      }
    });

    pi.on("session_shutdown", async (_event, _ctx) => {
      try {
        await service.flushAll();
      } catch (error) {
        reportError("session_shutdown", error);
      }
    });
  };
}
