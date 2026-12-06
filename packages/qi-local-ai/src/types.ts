// P-0001, D-0001, F-0001
export interface Clock {
  now(): number;
}

export interface EmbeddingProvider {
  readonly modelId: string;
  readonly dim: number;
  embedQuery(text: string): Promise<Float32Array>;
  embedPassage(text: string): Promise<Float32Array>;
  embedPassages(texts: readonly string[]): Promise<Float32Array[]>;
}

export interface VectorSpaceMeta {
  readonly modelId: string;
  readonly dim: number;
  readonly threshold: number;
  readonly calibrationVersion: string;
  readonly calibratedAt: number;
}

export interface CalibrationPair {
  readonly query: string;
  readonly passage: string;
  readonly positive: boolean;
}

export interface CalibrationReport {
  readonly modelId: string;
  readonly dim: number;
  readonly positiveCount: number;
  readonly negativeCount: number;
  readonly positiveMin: number;
  readonly positiveP10: number;
  readonly positiveMedian: number;
  readonly negativeP95: number;
  readonly negativeP99: number;
  readonly negativeMax: number;
  readonly recommendedThreshold: number;
  readonly separable: boolean;
}

export interface ChoiceRequest<T extends string = string> {
  readonly state: Record<string, unknown>;
  readonly instruction: string;
  readonly options: readonly T[];
  readonly timeoutMs?: number;
}

export interface ChoiceResult<T extends string = string> {
  readonly ok: boolean;
  readonly choice: T | null;
  readonly confidence: number;
  readonly probabilities: Record<string, number>;
  readonly raw: unknown;
  readonly backend: string;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface NoulRequest {
  readonly state: Record<string, unknown>;
  readonly instruction: string;
  readonly threshold?: number;
  readonly timeoutMs?: number;
}

export interface NoulResult {
  readonly ok: boolean;
  readonly verdict: "yes" | "no" | "abstain";
  readonly probability: number;
  readonly raw: unknown;
  readonly backend: string;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface ScoreDimensionSpec {
  readonly name: string;
  readonly instruction: string;
}

export interface ScoreRequest {
  readonly state: Record<string, unknown>;
  readonly dimensions: readonly ScoreDimensionSpec[];
  readonly timeoutMs?: number;
}

export interface ScoreResult {
  readonly ok: boolean;
  readonly scores: Record<string, number>;
  readonly raw: unknown;
  readonly backend: string;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface DecisionEngine {
  readonly backend: string;
  choice<T extends string>(request: ChoiceRequest<T>): Promise<ChoiceResult<T>>;
  noul(request: NoulRequest): Promise<NoulResult>;
  score(request: ScoreRequest): Promise<ScoreResult>;
}

export interface TextCompletionRequest {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly timeoutMs?: number;
}

export interface TextCompletionClient {
  complete(request: TextCompletionRequest): Promise<string>;
}
