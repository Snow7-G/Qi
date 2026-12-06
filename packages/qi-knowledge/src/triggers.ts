// P-0001, D-0001, F-0003
import { randomUUID } from "node:crypto";
import { hashNormalizedText, type Clock, type DecisionEngine } from "@qi/local-ai";
import type { DialogueTurnInput, KnowledgeStore } from "./types.js";

const DISSATISFACTION_PATTERNS: readonly RegExp[] = [
  /不对|搞错了|错了|别再|不要再|我说过|不是这样|停下|别这么做|记住以后|以后不要|再也不要/u,
  /\b(wrong|incorrect|stop doing|never do|i told you|don't use|do not use|actually it'?s|that'?s not right|quit doing)\b|\bcorrection\s*:/i,
];

export interface TriggerPolicyOptions {
  readonly dreamEveryNTurns?: number;
  readonly idleTimeoutMs?: number;
  readonly clock: Clock;
  readonly store: KnowledgeStore;
  readonly decisionEngine: DecisionEngine;
  readonly onDreamFlush: (sessionId: string, turns: readonly DialogueTurnInput[]) => Promise<void>;
  readonly onImmediateCorrection: (turn: DialogueTurnInput) => Promise<void>;
}

export function matchesDissatisfactionPreFilter(userText: string): boolean {
  const trimmed = userText.trim();
  if (trimmed.length < 4) return false;
  return DISSATISFACTION_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export class RsiTriggerPolicy {
  private readonly dreamEveryNTurns: number;
  private readonly idleTimeoutMs: number;
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(private readonly options: TriggerPolicyOptions) {
    this.dreamEveryNTurns = options.dreamEveryNTurns ?? 5;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 120_000;
  }

  async onTurnSettled(turn: DialogueTurnInput): Promise<{
    readonly immediateTriggered: boolean;
    readonly dreamTriggered: boolean;
  }> {
    const now = turn.timestamp ?? this.options.clock.now();
    const existing = this.options.store.getSessionState(turn.sessionId);
    const pendingTurns = (existing?.pendingTurns ?? 0) + 1;
    this.options.store.upsertSessionState({
      sessionId: turn.sessionId,
      lastDreamedTurnRef: existing?.lastDreamedTurnRef ?? null,
      pendingTurns,
      lastActivityAt: now,
      initMountState: existing?.initMountState ?? "unmounted",
      emptyMountAttempts: existing?.emptyMountAttempts ?? 0,
    });

    const immediate = await this.checkExplicitDissatisfaction(turn, now);
    if (immediate) {
      this.markDreamed(turn.sessionId, turn.turnRef, now);
      await this.options.onImmediateCorrection(turn);
      return { immediateTriggered: true, dreamTriggered: false };
    }

    this.options.store.enqueuePendingDreamTurn(turn.sessionId, turn, now);
    const queuedCount = this.options.store.countPendingDreamTurns(turn.sessionId);

    if (queuedCount >= this.dreamEveryNTurns) {
      this.clearIdleTimer(turn.sessionId);
      void this.flushDreaming(turn.sessionId).catch(() => undefined);
      return { immediateTriggered: false, dreamTriggered: true };
    }

    this.scheduleIdleTimer(turn.sessionId);
    return { immediateTriggered: false, dreamTriggered: false };
  }

  async flushDreaming(sessionId: string): Promise<void> {
    this.clearIdleTimer(sessionId);
    const previous = this.inFlight.get(sessionId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const queued = this.options.store.dequeuePendingDreamTurns(sessionId);
        if (queued.length === 0) return;
        try {
          await this.options.onDreamFlush(sessionId, queued);
          const lastTurn = queued[queued.length - 1]!;
          this.markDreamed(sessionId, lastTurn.turnRef, this.options.clock.now());
        } catch (error) {
          const now = this.options.clock.now();
          for (const item of queued) {
            this.options.store.enqueuePendingDreamTurn(sessionId, item, now);
          }
          throw error;
        }
      });
    this.inFlight.set(sessionId, next);
    const cleanup = () => {
      if (this.inFlight.get(sessionId) === next) {
        this.inFlight.delete(sessionId);
      }
    };
    next.then(cleanup, cleanup);
    await next;
  }

  async flushAll(): Promise<void> {
    const sessionIds = [
      ...new Set([
        ...this.options.store.listSessionsWithPendingDreamTurns(),
        ...this.idleTimers.keys(),
      ]),
    ];
    for (const sessionId of sessionIds) {
      await this.flushDreaming(sessionId);
    }
  }

  dispose(): void {
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer);
    }
    this.idleTimers.clear();
  }

  getPendingCount(sessionId: string): number {
    return this.options.store.countPendingDreamTurns(sessionId);
  }

  private async checkExplicitDissatisfaction(turn: DialogueTurnInput, now: number): Promise<boolean> {
    if (!matchesDissatisfactionPreFilter(turn.userText)) {
      return false;
    }
    const inputHash = hashNormalizedText(turn.userText);
    try {
      const choice = await this.options.decisionEngine.choice({
        state: { userText: turn.userText, assistantText: turn.assistantText },
        instruction:
          "Determine whether the user expresses explicit strong dissatisfaction or an explicit correction of a prior mistake.",
        options: ["explicit_dissatisfaction_or_correction", "normal_turn"] as const,
      });
      const confirmed = choice.ok && choice.choice === "explicit_dissatisfaction_or_correction";
      this.options.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId: turn.sessionId,
        stage: "trigger_dissatisfaction",
        inputHash,
        scoresJson: JSON.stringify({ ok: choice.ok, confidence: choice.confidence, choice: choice.choice }),
        decision: confirmed ? "IMMEDIATE_PRECIPITATE" : "DEFER_TO_DREAMING",
        reason: choice.error ?? "decision_engine_choice",
        createdAt: now,
      });
      return confirmed;
    } catch (error) {
      this.options.store.insertGateLog({
        id: `glog_${randomUUID()}`,
        sessionId: turn.sessionId,
        stage: "trigger_dissatisfaction",
        inputHash,
        scoresJson: "{}",
        decision: "DEFER_TO_DREAMING",
        reason: `decision_error:${error instanceof Error ? error.message : String(error)}`,
        createdAt: now,
      });
      return false;
    }
  }

  private markDreamed(sessionId: string, lastTurnRef: string, now: number): void {
    const existing = this.options.store.getSessionState(sessionId);
    this.options.store.upsertSessionState({
      sessionId,
      lastDreamedTurnRef: lastTurnRef,
      pendingTurns: 0,
      lastActivityAt: now,
      initMountState: existing?.initMountState ?? "unmounted",
      emptyMountAttempts: existing?.emptyMountAttempts ?? 0,
    });
  }

  private scheduleIdleTimer(sessionId: string): void {
    this.clearIdleTimer(sessionId);
    if (this.idleTimeoutMs <= 0) return;
    const timer = setTimeout(() => {
      this.idleTimers.delete(sessionId);
      void this.flushDreaming(sessionId).catch(() => undefined);
    }, this.idleTimeoutMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    this.idleTimers.set(sessionId, timer);
  }

  private clearIdleTimer(sessionId: string): void {
    const existing = this.idleTimers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
      this.idleTimers.delete(sessionId);
    }
  }
}
