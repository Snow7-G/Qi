// P-0001, D-0001, F-0004
export interface QuantitativeMetrics {
  readonly suite: string;
  readonly metrics: Readonly<Record<string, number | string | boolean>>;
}

export function percentileMs(samples: readonly number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Number(sorted[idx]!.toFixed(3));
}

export function formatMetricsLine(report: QuantitativeMetrics): string {
  return `[qi-acceptance:${report.suite}] ${JSON.stringify(report.metrics)}`;
}

export function buildKnowledgeBody(topic: string, detail: string): string {
  return `Topic: ${topic}. Verified reusable guidance: ${detail}. Always validate configuration against target runtime constraints, preserve idempotency across retries, enforce explicit timeout bounds, and confirm observable signals after applying this pattern across independent sessions.`;
}
