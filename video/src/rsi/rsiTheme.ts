// P-0001, D-0001, F-0004
import { interpolate, spring } from "remotion";

export const rsiTheme = {
  bg: "#07090f",
  bgElevated: "#101420",
  card: "rgba(18, 23, 36, 0.86)",
  cardBorder: "rgba(148, 163, 184, 0.16)",
  text: "#f8fafc",
  muted: "#94a3b8",
  dim: "#64748b",
  violet: "#8b7cf6",
  violetSoft: "rgba(139, 124, 246, 0.16)",
  emerald: "#34d399",
  emeraldSoft: "rgba(52, 211, 153, 0.14)",
  cyan: "#38bdf8",
  amber: "#fbbf24",
  rose: "#fb7185",
  roseSoft: "rgba(251, 113, 133, 0.14)",
  fontSans: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif',
  fontMono: '"SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
} as const;

export const RSI_FPS = 30;

export interface RsiSceneTiming {
  readonly id: string;
  readonly durationSec: number;
  readonly audioFile: string;
  readonly caption: string;
}

export const DEFAULT_RSI_SCENES: readonly RsiSceneTiming[] = [
  {
    id: "hook",
    durationSec: 14.5,
    audioFile: "vo/scene-1.mp3",
    caption: "Most coding agents mix short-term memory with long-term learning — meet qi.",
  },
  {
    id: "planes",
    durationSec: 15.6,
    audioFile: "vo/scene-2.mp3",
    caption: "Zero edits to Pi core: two independent local TypeScript services on native SQLite.",
  },
  {
    id: "memory",
    durationSec: 14.3,
    audioFile: "vo/scene-3.mp3",
    caption: "Small-to-Big parent hooks recall exact ports, flags, and logs across 36+ turns.",
  },
  {
    id: "knowledge",
    durationSec: 18.0,
    audioFile: "vo/scene-4.mp3",
    caption: "3-independent-session anti-echo-chamber promotion and immutable facts.",
  },
  {
    id: "benchmarks",
    durationSec: 18.3,
    audioFile: "vo/scene-5.mp3",
    caption: "Subgraph-only zero-LLM reads: 0.0% false injection and 3.0 ms p95 on Apple M5.",
  },
  {
    id: "closing",
    durationSec: 7.8,
    audioFile: "vo/scene-6.mp3",
    caption: "Remember everything here. Get better everywhere.",
  },
];

export const RSI_TOTAL_DURATION_FRAMES = Math.round(
  DEFAULT_RSI_SCENES.reduce((acc, s) => acc + s.durationSec, 0) * RSI_FPS,
);

export function fadeInUp(frame: number, fps: number, delayFrames = 0) {
  const local = Math.max(0, frame - delayFrames);
  const progress = spring({
    frame: local,
    fps,
    config: { damping: 18, stiffness: 120, mass: 0.7 },
  });
  const opacity = interpolate(local, [0, 14], [0, 1], { extrapolateRight: "clamp" });
  const translateY = interpolate(progress, [0, 1], [28, 0]);
  return { opacity, transform: `translateY(${translateY}px)` };
}

export function sceneFade(frame: number, durationInFrames: number): number {
  const fadeIn = interpolate(frame, [0, 12], [0, 1], { extrapolateRight: "clamp" });
  const fadeOut = interpolate(frame, [durationInFrames - 12, durationInFrames], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return fadeIn * fadeOut;
}
