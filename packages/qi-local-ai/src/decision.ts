// P-0001, D-0001, F-0001
import type {
  ChoiceRequest,
  ChoiceResult,
  DecisionEngine,
  NoulRequest,
  NoulResult,
  ScoreRequest,
  ScoreResult,
  TextCompletionClient,
} from "./types.js";
import { extractStrictJson, isPlainRecord, isValidUnitScore, withTimeout } from "./utils.js";

function validateChoicePayload<T extends string>(
  raw: unknown,
  options: readonly T[],
  backend: string,
  latencyMs: number,
): ChoiceResult<T> {
  if (!isPlainRecord(raw) || typeof raw.choice !== "string") {
    return { ok: false, choice: null, confidence: 0, probabilities: {}, raw, backend, latencyMs, error: "missing choice" };
  }
  if (!options.includes(raw.choice as T)) {
    return {
      ok: false,
      choice: null,
      confidence: 0,
      probabilities: {},
      raw,
      backend,
      latencyMs,
      error: `unknown choice option: ${raw.choice}`,
    };
  }
  if (!isValidUnitScore(raw.confidence)) {
    return {
      ok: false,
      choice: null,
      confidence: 0,
      probabilities: {},
      raw,
      backend,
      latencyMs,
      error: "missing or invalid choice confidence",
    };
  }
  const confidence = raw.confidence;
  const probabilities: Record<string, number> = {};
  if (isPlainRecord(raw.probabilities)) {
    for (const [k, v] of Object.entries(raw.probabilities)) {
      if (!isValidUnitScore(v)) {
        return {
          ok: false,
          choice: null,
          confidence: 0,
          probabilities: {},
          raw,
          backend,
          latencyMs,
          error: `invalid probability for ${k}`,
        };
      }
      probabilities[k] = v;
    }
  }
  return { ok: true, choice: raw.choice as T, confidence, probabilities, raw, backend, latencyMs };
}

function validateNoulPayload(
  raw: unknown,
  threshold: number,
  backend: string,
  latencyMs: number,
): NoulResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, verdict: "abstain", probability: 0.5, raw, backend, latencyMs, error: "invalid noul payload" };
  }
  const prob = raw.probability ?? raw.noul;
  if (!isValidUnitScore(prob)) {
    return { ok: false, verdict: "abstain", probability: 0.5, raw, backend, latencyMs, error: "invalid noul probability" };
  }
  const verdict = raw.verdict === "abstain" ? "abstain" : prob >= threshold ? "yes" : "no";
  return { ok: true, verdict, probability: prob, raw, backend, latencyMs };
}

function validateScorePayload(
  raw: unknown,
  dimensionNames: readonly string[],
  backend: string,
  latencyMs: number,
): ScoreResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, scores: {}, raw, backend, latencyMs, error: "invalid score payload" };
  }
  const scoreMap = isPlainRecord(raw.scores) ? raw.scores : raw;
  const scores: Record<string, number> = {};
  for (const name of dimensionNames) {
    const val = scoreMap[name];
    if (!isValidUnitScore(val)) {
      return { ok: false, scores: {}, raw, backend, latencyMs, error: `invalid score for dimension ${name}` };
    }
    scores[name] = val;
  }
  return { ok: true, scores, raw, backend, latencyMs };
}

export class FastLlmDecisionEngine implements DecisionEngine {
  readonly backend: string;

  constructor(
    private readonly client: TextCompletionClient,
    backendName = "fast-llm-fallback",
  ) {
    this.backend = backendName;
  }

  async choice<T extends string>(request: ChoiceRequest<T>): Promise<ChoiceResult<T>> {
    const started = Date.now();
    try {
      const text = await withTimeout(
        this.client.complete({
          systemPrompt: `Return strict JSON only: {"choice":"<one of options>","confidence":0.0..1.0}. Allowed options: ${JSON.stringify(request.options)}.`,
          userPrompt: JSON.stringify({ instruction: request.instruction, state: request.state }),
          temperature: 0,
          maxTokens: 200,
          timeoutMs: request.timeoutMs,
        }),
        request.timeoutMs,
        "FastLlmDecisionEngine.choice",
      );
      const parsed = extractStrictJson(text);
      const latencyMs = Date.now() - started;
      if (!parsed.ok) {
        return { ok: false, choice: null, confidence: 0, probabilities: {}, raw: text, backend: this.backend, latencyMs, error: parsed.error };
      }
      return validateChoicePayload(parsed.value, request.options, this.backend, latencyMs);
    } catch (error) {
      return {
        ok: false,
        choice: null,
        confidence: 0,
        probabilities: {},
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async noul(request: NoulRequest): Promise<NoulResult> {
    const started = Date.now();
    try {
      const text = await withTimeout(
        this.client.complete({
          systemPrompt: 'Return strict JSON only: {"probability":0.0..1.0}. High probability means yes.',
          userPrompt: JSON.stringify({ instruction: request.instruction, state: request.state }),
          temperature: 0,
          maxTokens: 120,
          timeoutMs: request.timeoutMs,
        }),
        request.timeoutMs,
        "FastLlmDecisionEngine.noul",
      );
      const parsed = extractStrictJson(text);
      const latencyMs = Date.now() - started;
      if (!parsed.ok) {
        return { ok: false, verdict: "abstain", probability: 0.5, raw: text, backend: this.backend, latencyMs, error: parsed.error };
      }
      return validateNoulPayload(parsed.value, request.threshold ?? 0.5, this.backend, latencyMs);
    } catch (error) {
      return {
        ok: false,
        verdict: "abstain",
        probability: 0.5,
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async score(request: ScoreRequest): Promise<ScoreResult> {
    const started = Date.now();
    const dimNames = request.dimensions.map((d) => d.name);
    try {
      const text = await withTimeout(
        this.client.complete({
          systemPrompt: `Return strict JSON only: {"scores":{...}} with finite numbers in [0,1] for every requested dimension: ${JSON.stringify(dimNames)}.`,
          userPrompt: JSON.stringify({ dimensions: request.dimensions, state: request.state }),
          temperature: 0,
          maxTokens: 300,
          timeoutMs: request.timeoutMs,
        }),
        request.timeoutMs,
        "FastLlmDecisionEngine.score",
      );
      const parsed = extractStrictJson(text);
      const latencyMs = Date.now() - started;
      if (!parsed.ok) {
        return { ok: false, scores: {}, raw: text, backend: this.backend, latencyMs, error: parsed.error };
      }
      return validateScorePayload(parsed.value, dimNames, this.backend, latencyMs);
    } catch (error) {
      return {
        ok: false,
        scores: {},
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

export class OllamaDecisionEngine extends FastLlmDecisionEngine {
  constructor(options: { readonly baseUrl?: string; readonly model?: string; readonly timeoutMs?: number } = {}) {
    const baseUrl = (options.baseUrl ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
    const model = options.model ?? "d3:2b";
    const defaultTimeout = options.timeoutMs ?? 10_000;
    const client: TextCompletionClient = {
      async complete(req) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? defaultTimeout);
        try {
          const res = await fetch(`${baseUrl}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model,
              stream: false,
              format: "json",
              options: { temperature: 0 },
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
    super(client, `ollama:${model}`);
  }
}

export class JevDecisionEngine implements DecisionEngine {
  readonly backend = "jev";
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(options: { readonly apiKey: string; readonly baseUrl?: string; readonly model?: string }) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? "https://api.typesafe.ai/v1").replace(/\/+$/, "");
    this.model = options.model ?? "jev-1.13.0";
  }

  async choice<T extends string>(request: ChoiceRequest<T>): Promise<ChoiceResult<T>> {
    const started = Date.now();
    try {
      const payload = await this.postSystemOne(
        request.state,
        { q: { type: "choice", instructions: request.instruction, options: Object.fromEntries(request.options.map((o) => [o, o])) } },
        request.timeoutMs,
      );
      const ans = isPlainRecord(payload.answers) ? payload.answers.q : null;
      return validateChoicePayload(ans, request.options, this.backend, Date.now() - started);
    } catch (error) {
      return {
        ok: false,
        choice: null,
        confidence: 0,
        probabilities: {},
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async noul(request: NoulRequest): Promise<NoulResult> {
    const started = Date.now();
    try {
      const payload = await this.postSystemOne(
        request.state,
        { q: { type: "noul", instructions: request.instruction } },
        request.timeoutMs,
      );
      const ans = isPlainRecord(payload.answers) ? payload.answers.q : null;
      return validateNoulPayload(ans, request.threshold ?? 0.5, this.backend, Date.now() - started);
    } catch (error) {
      return {
        ok: false,
        verdict: "abstain",
        probability: 0.5,
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async score(request: ScoreRequest): Promise<ScoreResult> {
    const started = Date.now();
    const questions: Record<string, unknown> = {};
    for (const dim of request.dimensions) {
      questions[dim.name] = { type: "noul", instructions: dim.instruction };
    }
    try {
      const payload = await this.postSystemOne(request.state, questions, request.timeoutMs);
      const answers = isPlainRecord(payload.answers) ? payload.answers : {};
      const mapped: Record<string, unknown> = {};
      for (const dim of request.dimensions) {
        const entry = answers[dim.name];
        mapped[dim.name] = isPlainRecord(entry) ? entry.noul ?? entry.probability : undefined;
      }
      return validateScorePayload({ scores: mapped }, request.dimensions.map((d) => d.name), this.backend, Date.now() - started);
    } catch (error) {
      return {
        ok: false,
        scores: {},
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async postSystemOne(
    state: Record<string, unknown>,
    questions: Record<string, unknown>,
    timeoutMs = 10_000,
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/system-one`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.model, state, questions }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Jev HTTP ${res.status}`);
      return (await res.json()) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface ScriptedDecisionHandlers {
  readonly onChoice?: (request: ChoiceRequest<string>) => unknown | Promise<unknown>;
  readonly onNoul?: (request: NoulRequest) => unknown | Promise<unknown>;
  readonly onScore?: (request: ScoreRequest) => unknown | Promise<unknown>;
}

export class ScriptedDecisionEngine implements DecisionEngine {
  readonly backend = "scripted";
  public callCount = 0;

  constructor(private readonly handlers: ScriptedDecisionHandlers = {}) {}

  async choice<T extends string>(request: ChoiceRequest<T>): Promise<ChoiceResult<T>> {
    this.callCount += 1;
    const started = Date.now();
    try {
      const raw = this.handlers.onChoice
        ? await withTimeout(Promise.resolve(this.handlers.onChoice(request)), request.timeoutMs, "Scripted.choice")
        : { choice: request.options[0], confidence: 1 };
      return validateChoicePayload(raw, request.options, this.backend, Date.now() - started);
    } catch (error) {
      return {
        ok: false,
        choice: null,
        confidence: 0,
        probabilities: {},
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async noul(request: NoulRequest): Promise<NoulResult> {
    this.callCount += 1;
    const started = Date.now();
    try {
      const raw = this.handlers.onNoul
        ? await withTimeout(Promise.resolve(this.handlers.onNoul(request)), request.timeoutMs, "Scripted.noul")
        : { probability: 0 };
      return validateNoulPayload(raw, request.threshold ?? 0.5, this.backend, Date.now() - started);
    } catch (error) {
      return {
        ok: false,
        verdict: "abstain",
        probability: 0.5,
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async score(request: ScoreRequest): Promise<ScoreResult> {
    this.callCount += 1;
    const started = Date.now();
    try {
      const raw = this.handlers.onScore
        ? await withTimeout(Promise.resolve(this.handlers.onScore(request)), request.timeoutMs, "Scripted.score")
        : { scores: Object.fromEntries(request.dimensions.map((d) => [d.name, 0])) };
      return validateScorePayload(raw, request.dimensions.map((d) => d.name), this.backend, Date.now() - started);
    } catch (error) {
      return {
        ok: false,
        scores: {},
        raw: null,
        backend: this.backend,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
