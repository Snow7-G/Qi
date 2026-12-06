// P-0001, D-0001, F-0004
import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { fadeInUp, rsiTheme, sceneFade } from "./rsiTheme";
import { SceneBackdrop } from "./ScenesPart1";

export const Scene5Benchmarks: React.FC<{ readonly durationInFrames: number }> = ({ durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = sceneFade(frame, durationInFrames);

  const metrics = [
    {
      label: "FALSE INJECTION (50 DISTRACTORS)",
      value: "0.0%",
      sub: "Memory & Knowledge · bilingual CN/EN",
      color: rsiTheme.emerald,
      delay: 18,
    },
    {
      label: "REAL ONLINE READ LATENCY (p95)",
      value: "3.0 ms",
      sub: "Apple M5 · incl. ONNX E5 inference",
      color: rsiTheme.cyan,
      delay: 42,
    },
    {
      label: "ONLINE GENERATIVE LLM CALLS",
      value: "0",
      sub: "100% session subgraph · pure cosine + MMR",
      color: rsiTheme.violet,
      delay: 66,
    },
    {
      label: "EMPIRICAL E5 THRESHOLD",
      value: "0.891",
      sub: "Auto-adapted above E5 negMax 0.858",
      color: rsiTheme.amber,
      delay: 90,
    },
  ];

  const dots = Array.from({ length: 48 }, (_, i) => ({
    x: 42 + ((i * 73) % 720),
    y: 26 + ((i * 41) % 130),
    active: i < 8,
  }));
  const haloScale = interpolate(frame, [100, 150], [0.4, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <SceneBackdrop accent={rsiTheme.emerald}>
      <AbsoluteFill style={{ opacity, padding: "84px 120px", justifyContent: "space-between" }}>
        <div style={fadeInUp(frame, fps, 4)}>
          <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 20, color: rsiTheme.emerald, letterSpacing: 2.5 }}>
            04 · SUBGRAPH-ONLY READS & APPLE M5 BENCHMARKS
          </div>
          <div style={{ fontSize: 56, fontWeight: 700, letterSpacing: -1.5, marginTop: 10 }}>
            Real local hardware. Measurable precision.
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 24 }}>
          {metrics.map((m) => (
            <div
              key={m.label}
              style={{
                ...fadeInUp(frame, fps, m.delay),
                padding: 30,
                borderRadius: 22,
                background: rsiTheme.card,
                border: `1px solid ${m.color}55`,
              }}
            >
              <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 15, color: rsiTheme.muted, letterSpacing: 1 }}>
                {m.label}
              </div>
              <div style={{ fontSize: 64, fontWeight: 750, color: m.color, marginTop: 16, letterSpacing: -2 }}>
                {m.value}
              </div>
              <div style={{ fontSize: 19, color: rsiTheme.muted, marginTop: 12, lineHeight: 1.4 }}>{m.sub}</div>
            </div>
          ))}
        </div>

        <div
          style={{
            ...fadeInUp(frame, fps, 110),
            padding: "26px 36px",
            borderRadius: 22,
            background: rsiTheme.card,
            border: `1px solid ${rsiTheme.cardBorder}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 18, color: rsiTheme.emerald }}>
              2,000 GLOBAL NODES → SUBGRAPH SLICE ONLY
            </div>
            <div style={{ fontSize: 24, color: rsiTheme.muted, marginTop: 8 }}>
              Unhooked global nodes never leak. Cross-vendor Codex red-team audited.
            </div>
          </div>

          <svg width={800} height={180} viewBox="0 0 800 180">
            <ellipse
              cx={260}
              cy={90}
              rx={160 * haloScale}
              ry={68 * haloScale}
              fill="rgba(52, 211, 153, 0.12)"
              stroke={rsiTheme.emerald}
              strokeWidth={2}
              strokeDasharray="6 6"
            />
            {dots.map((d, idx) => (
              <circle
                key={idx}
                cx={d.active ? 140 + (idx % 4) * 75 : d.x}
                cy={d.active ? 60 + Math.floor(idx / 4) * 58 : d.y}
                r={d.active ? 8 : 4}
                fill={d.active ? rsiTheme.emerald : "rgba(148,163,184,0.28)"}
              />
            ))}
          </svg>
        </div>
      </AbsoluteFill>
    </SceneBackdrop>
  );
};

export const Scene6Closing: React.FC<{ readonly durationInFrames: number }> = ({ durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = sceneFade(frame, durationInFrames);

  return (
    <SceneBackdrop accent={rsiTheme.violet}>
      <AbsoluteFill style={{ opacity, justifyContent: "center", alignItems: "center", textAlign: "center" }}>
        <div style={{ ...fadeInUp(frame, fps, 6), display: "flex", flexDirection: "column", alignItems: "center" }}>
          <Img
            src={staticFile("qi-icon.png")}
            style={{
              width: 120,
              height: 120,
              borderRadius: 28,
              boxShadow: `0 24px 70px ${rsiTheme.violet}55`,
              marginBottom: 28,
            }}
          />
          <div style={{ fontSize: 96, fontWeight: 750, letterSpacing: -3 }}>qi</div>
          <div style={{ fontSize: 42, fontWeight: 600, marginTop: 14, letterSpacing: -0.8 }}>
            Remember everything here. <span style={{ color: rsiTheme.emerald }}>Get better everywhere.</span>
          </div>
          <div
            style={{
              fontFamily: rsiTheme.fontMono,
              fontSize: 21,
              color: rsiTheme.muted,
              marginTop: 42,
              letterSpacing: 1.5,
            }}
          >
            ZERO PI-CORE EDITS · NODE:SQLITE WAL · ONNX E5 · OLLAMA · MIT
          </div>
        </div>
      </AbsoluteFill>
    </SceneBackdrop>
  );
};
