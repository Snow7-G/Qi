// P-0001, D-0001, F-0004
import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { fadeInUp, rsiTheme, sceneFade } from "./rsiTheme";

export const SceneBackdrop: React.FC<{ readonly accent?: string; readonly children: React.ReactNode }> = ({
  accent = rsiTheme.violet,
  children,
}) => {
  return (
    <AbsoluteFill
      style={{
        backgroundColor: rsiTheme.bg,
        backgroundImage: `radial-gradient(circle at 20% 18%, ${accent}22 0%, transparent 48%), radial-gradient(circle at 82% 80%, ${rsiTheme.emerald}14 0%, transparent 45%)`,
        fontFamily: rsiTheme.fontSans,
        color: rsiTheme.text,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage:
            "linear-gradient(rgba(148,163,184,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(148,163,184,0.04) 1px, transparent 1px)",
          backgroundSize: "64px 64px",
        }}
      />
      {children}
    </AbsoluteFill>
  );
};

export const Scene1Hook: React.FC<{ readonly durationInFrames: number }> = ({ durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = sceneFade(frame, durationInFrames);
  const showSolution = frame >= 245;
  const problemFade = interpolate(frame, [225, 250], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const solutionFade = interpolate(frame, [245, 270], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <SceneBackdrop accent={showSolution ? rsiTheme.violet : rsiTheme.rose}>
      <AbsoluteFill style={{ opacity, justifyContent: "center", alignItems: "center", padding: "0 140px" }}>
        <div
          style={{
            position: "absolute",
            textAlign: "center",
            opacity: problemFade,
            maxWidth: 1320,
          }}
        >
          <div
            style={{
              ...fadeInUp(frame, fps, 4),
              fontFamily: rsiTheme.fontMono,
              fontSize: 22,
              letterSpacing: 3,
              textTransform: "uppercase",
              color: rsiTheme.rose,
              marginBottom: 28,
            }}
          >
            THE AGENT MEMORY TRAP
          </div>
          <div
            style={{
              ...fadeInUp(frame, fps, 14),
              fontSize: 78,
              fontWeight: 700,
              lineHeight: 1.12,
              letterSpacing: -2,
            }}
          >
            Agents forget what matters.
            <br />
            <span style={{ color: rsiTheme.muted }}>Or worse — they memorize noise.</span>
          </div>
          <div
            style={{
              ...fadeInUp(frame, fps, 42),
              display: "flex",
              gap: 20,
              justifyContent: "center",
              marginTop: 48,
            }}
          >
            {["Context Drift", "Noisy Prompt Injection", "Self-Reinforcing Hallucinations"].map((pill) => (
              <div
                key={pill}
                style={{
                  padding: "12px 24px",
                  borderRadius: 999,
                  background: rsiTheme.roseSoft,
                  border: `1px solid ${rsiTheme.rose}44`,
                  color: "#fda4af",
                  fontSize: 24,
                  fontWeight: 500,
                }}
              >
                {pill}
              </div>
            ))}
          </div>
        </div>

        <div
          style={{
            position: "absolute",
            textAlign: "center",
            opacity: solutionFade,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
          }}
        >
          <Img
            src={staticFile("qi-icon.png")}
            style={{
              width: 112,
              height: 112,
              borderRadius: 26,
              marginBottom: 28,
              boxShadow: `0 20px 60px ${rsiTheme.violet}55`,
            }}
          />
          <div style={{ fontSize: 96, fontWeight: 750, letterSpacing: -3 }}>qi</div>
          <div
            style={{
              fontSize: 36,
              color: rsiTheme.muted,
              marginTop: 14,
              letterSpacing: -0.4,
            }}
          >
            Soft-Asset <span style={{ color: rsiTheme.emerald, fontWeight: 600 }}>Recursive Self-Improvement</span> for Coding Agents
          </div>
        </div>
      </AbsoluteFill>
    </SceneBackdrop>
  );
};

export const Scene2Planes: React.FC<{ readonly durationInFrames: number }> = ({ durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = sceneFade(frame, durationInFrames);

  return (
    <SceneBackdrop accent={rsiTheme.cyan}>
      <AbsoluteFill style={{ opacity, padding: "88px 120px", justifyContent: "space-between" }}>
        <div style={fadeInUp(frame, fps, 4)}>
          <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 20, color: rsiTheme.cyan, letterSpacing: 2.5 }}>
            01 · TWO-PLANE ARCHITECTURE
          </div>
          <div style={{ fontSize: 58, fontWeight: 700, letterSpacing: -1.5, marginTop: 10 }}>
            Decoupled by design. Zero edits to Pi core.
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 28 }}>
          <div
            style={{
              ...fadeInUp(frame, fps, 22),
              padding: "20px 44px",
              borderRadius: 18,
              background: rsiTheme.card,
              border: `1px solid ${rsiTheme.emerald}66`,
              display: "flex",
              alignItems: "center",
              gap: 20,
            }}
          >
            <span style={{ width: 14, height: 14, borderRadius: 999, background: rsiTheme.emerald }} />
            <span style={{ fontSize: 28, fontWeight: 600 }}>@earendil-works/pi-coding-agent</span>
            <span
              style={{
                fontFamily: rsiTheme.fontMono,
                fontSize: 18,
                color: rsiTheme.emerald,
                background: rsiTheme.emeraldSoft,
                padding: "6px 14px",
                borderRadius: 999,
              }}
            >
              0 CORE EDITS · STANDARD EXTENSION HOOKS
            </span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 36, width: "100%" }}>
            <div
              style={{
                ...fadeInUp(frame, fps, 52),
                padding: 36,
                borderRadius: 24,
                background: rsiTheme.card,
                border: `1px solid ${rsiTheme.cyan}55`,
              }}
            >
              <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 20, color: rsiTheme.cyan }}>@qi/memory · memory.db</div>
              <div style={{ fontSize: 38, fontWeight: 700, marginTop: 10 }}>Remember everything here</div>
              <div style={{ fontSize: 23, color: rsiTheme.muted, marginTop: 14, lineHeight: 1.5 }}>
                Strict single-session lossless ledger. Small-to-Big parent hooks preserve exact ports, flags, and stack traces.
              </div>
            </div>

            <div
              style={{
                ...fadeInUp(frame, fps, 80),
                padding: 36,
                borderRadius: 24,
                background: rsiTheme.card,
                border: `1px solid ${rsiTheme.violet}66`,
              }}
            >
              <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 20, color: rsiTheme.violet }}>@qi/knowledge · knowledge.db</div>
              <div style={{ fontSize: 38, fontWeight: 700, marginTop: 10 }}>Get better across sessions</div>
              <div style={{ fontSize: 23, color: rsiTheme.muted, marginTop: 14, lineHeight: 1.5 }}>
                Soft-asset RSI knowledge graph. Two-stage quality gates, anti-echo-chamber promotion, and immutable facts.
              </div>
            </div>
          </div>

          <div
            style={{
              ...fadeInUp(frame, fps, 120),
              width: "100%",
              padding: "20px 36px",
              borderRadius: 18,
              background: "rgba(15, 23, 42, 0.9)",
              border: `1px solid ${rsiTheme.cardBorder}`,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontFamily: rsiTheme.fontMono,
              fontSize: 21,
              color: rsiTheme.muted,
            }}
          >
            <span style={{ color: rsiTheme.text, fontWeight: 600 }}>@qi/local-ai</span>
            <span>node:sqlite WAL</span>
            <span>ONNX multilingual-e5-small</span>
            <span>Ollama Decision Engine</span>
            <span style={{ color: rsiTheme.emerald }}>Zero External Servers</span>
          </div>
        </div>

        <div style={{ height: 12 }} />
      </AbsoluteFill>
    </SceneBackdrop>
  );
};
