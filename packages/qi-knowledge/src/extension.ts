// P-0001, D-0001, F-0003
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { withTimeout } from "@qi/local-ai";
import type { QiKnowledgeService } from "./service.js";
import type { DialogueTurnInput } from "./types.js";

export interface QiKnowledgeExtensionOptions {
  readonly readTimeoutMs?: number;
  readonly topK?: number;
  readonly fullBodyCount?: number;
  readonly maxMount?: number;
  readonly resolveSessionId?: (ctx: ExtensionContext) => string;
  readonly onError?: (stage: string, error: unknown) => void;
}

function defaultResolveSessionId(ctx: ExtensionContext): string {
  const sessionFile =
    typeof ctx.sessionManager.getSessionFile === "function"
      ? ctx.sessionManager.getSessionFile()
      : undefined;
  if (sessionFile) return sessionFile;
  const cwd = typeof ctx.cwd === "string" && ctx.cwd.trim() ? ctx.cwd.trim() : "";
  const id = ctx.sessionManager.getSessionId();
  return cwd ? `${cwd}::${id}` : id;
}

function extractText(content: unknown): string {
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

function extractLatestTurn(
  ctx: ExtensionContext,
  resolveSessionId: (ctx: ExtensionContext) => string,
): DialogueTurnInput | null {
  const sessionId = resolveSessionId(ctx);
  const branch = ctx.sessionManager.getBranch();
  let lastUserIdx = -1;
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry && entry.type === "message" && entry.message.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return null;
  const userEntry = branch[lastUserIdx]!;
  if (userEntry.type !== "message" || !("content" in userEntry.message)) return null;
  const userText = extractText(userEntry.message.content).trim();
  if (!userText) return null;

  const assistantParts: string[] = [];
  const toolParts: string[] = [];
  for (let i = lastUserIdx + 1; i < branch.length; i += 1) {
    const entry = branch[i];
    if (!entry || entry.type !== "message" || !("content" in entry.message)) continue;
    const text = extractText(entry.message.content).trim();
    if (!text) continue;
    if (entry.message.role === "assistant") {
      assistantParts.push(text);
    } else if (entry.message.role === "toolResult") {
      toolParts.push(text.slice(0, 400));
    }
  }
  const assistantText = assistantParts.join("\n").trim();
  if (!assistantText) return null;
  return {
    sessionId,
    turnRef: userEntry.id,
    userText,
    assistantText,
    toolSummary: toolParts.length > 0 ? toolParts.join("\n") : undefined,
  };
}

function createGetLeafContentTool(
  service: QiKnowledgeService,
  resolveSessionId: (ctx: ExtensionContext) => string,
): ToolDefinition<any, { found: boolean; uuid: string }> {
  return {
    name: "get_leaf_content",
    label: "Read full knowledge leaf",
    description:
      "Retrieve the complete immutable full text of a knowledge node or raw_fact by its UUID from the local qi knowledge graph.",
    promptSnippet: "get_leaf_content: fetch full knowledge body or raw evidence by UUID.",
    parameters: {
      type: "object",
      properties: {
        uuid: {
          type: "string",
          description: "Exact UUID of a knowledge node or raw_fact listed in the knowledge index.",
        },
      },
      required: ["uuid"],
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const uuid = params && typeof params === "object" && typeof (params as { uuid?: unknown }).uuid === "string"
        ? (params as { uuid: string }).uuid
        : "";
      const sessionId = ctx ? resolveSessionId(ctx) : undefined;
      const leaf = service.getLeafContent(uuid, sessionId);
      if (!leaf.found) {
        return {
          content: [{ type: "text", text: leaf.error ?? `Leaf not found: ${uuid}` }],
          details: { found: false, uuid },
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `# ${leaf.title ?? leaf.uuid} (${leaf.sourceKind})\n\n${leaf.content ?? ""}`,
          },
        ],
        details: { found: true, uuid: leaf.uuid },
      };
    },
  };
}

export function createQiKnowledgeExtension(
  service: QiKnowledgeService,
  options: QiKnowledgeExtensionOptions = {},
): ExtensionFactory {
  const readTimeoutMs = options.readTimeoutMs ?? 280;
  const resolveSessionId = options.resolveSessionId ?? defaultResolveSessionId;
  const reportError = options.onError ?? (() => undefined);

  return (pi: ExtensionAPI) => {
    pi.registerTool(createGetLeafContentTool(service, resolveSessionId));

    pi.on("before_agent_start", async (event, ctx) => {
      if (event.messageType !== "user" || !event.prompt.trim()) return;
      try {
        const sessionId = resolveSessionId(ctx);
        const readResult = await withTimeout(
          (async () => {
            await service.mountSessionSubgraph(sessionId, event.prompt, options.maxMount);
            return service.retrieveFromSubgraph(sessionId, event.prompt, {
              topK: options.topK,
              fullBodyCount: options.fullBodyCount,
            });
          })(),
          readTimeoutMs,
          "qi-knowledge.before_agent_start",
        );
        if (readResult.markdown) {
          event.systemPromptOptions.sections.qi_knowledge = readResult.markdown;
        } else {
          delete event.systemPromptOptions.sections.qi_knowledge;
        }
      } catch (error) {
        reportError("before_agent_start", error);
      }
    });

    pi.on("agent_settled", async (event, ctx) => {
      if (event.aborted) return;
      try {
        const turn = extractLatestTurn(ctx, resolveSessionId);
        if (!turn) return;
        await service.onTurnSettled(turn);
      } catch (error) {
        reportError("agent_settled", error);
      }
    });

    pi.on("session_shutdown", async (_event, ctx) => {
      try {
        const sessionId = resolveSessionId(ctx);
        await service.flushDreaming(sessionId);
      } catch (error) {
        reportError("session_shutdown", error);
      }
    });
  };
}
