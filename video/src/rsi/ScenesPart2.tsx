// P-0001, D-0001, F-0004
import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { fadeInUp, rsiTheme, sceneFade } from "./rsiTheme";
import { SceneBackdrop } from "./ScenesPart1";

export const Scene3Memory: React.FC<{ readonly durationInFrames: number }> = ({ durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = sceneFade(frame, durationInFrames);
  const qiBar = interpolate(frame, [110, 175], [0, 100], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const deletedOpacity = interpolate(frame, [150, 190], [1, 0.22], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <SceneBackdrop accent={rsiTheme.cyan}>
      <AbsoluteFill style={{ opacity, padding: "88px 120px", justifyContent: "space-between" }}>
        <div style={fadeInUp(frame, fps, 4)}>
          <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 20, color: rsiTheme.cyan, letterSpacing: 2.5 }}>
            02 · SINGLE-SESSION LOSSLESS MEMORY
          </div>
          <div style={{ fontSize: 58, fontWeight: 700, letterSpacing: -1.5, marginTop: 10 }}>
            Small-to-Big parent hooks. Zero lost parameters.
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1.15fr 0.85fr", gap: 40, alignItems: "center" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            {[
              {
                op: "UPDATE",
                color: rsiTheme.emerald,
                summary: "pg_pool_max = 42 · schema billing_v3 · --pg-strict-ssl",
                hook: "1:N parent hooks → turn #1 (billing_v2) + turn #31 (billing_v3)",
                delay: 24,
                dim: 1,
              },
              {
                op: "ADD",
                color: rsiTheme.cyan,
                summary: "25k-token build dump capped with head+tail marker",
                hook: "verbatim tail preserved → ERR_SWIFT_SDK_2701_FATAL",
                delay: 54,
                dim: 1,
              },
              {
                op: "DELETE",
                color: rsiTheme.rose,
                summary: "Legacy staging webhook port 8088",
                hook: "Retracted at turn #32 → 100% suppressed from future recall",
                delay: 84,
                dim: deletedOpacity,
              },
            ].map((row) => (
              <div
                key={row.op}
                style={{
                  ...fadeInUp(frame, fps, row.delay),
                  opacity: fadeInUp(frame, fps, row.delay).opacity * row.dim,
                  padding: "24px 28px",
                  borderRadius: 20,
                  background: rsiTheme.card,
                  border: `1px solid ${row.color}55`,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <span
                    style={{
                      fontFamily: rsiTheme.fontMono,
                      fontSize: 16,
                      fontWeight: 700,
                      color: row.color,
                      background: `${row.color}22`,
                      padding: "4px 12px",
                      borderRadius: 8,
                    }}
                  >
                    {row.op}
                  </span>
                  <span style={{ fontSize: 25, fontWeight: 600 }}>{row.summary}</span>
                </div>
                <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 18, color: rsiTheme.muted, marginTop: 10 }}>
                  {row.hook}
                </div>
              </div>
            ))}
          </div>

          <div
            style={{
              ...fadeInUp(frame, fps, 100),
              padding: 36,
              borderRadius: 24,
              background: rsiTheme.card,
              border: `1px solid ${rsiTheme.cardBorder}`,
            }}
          >
            <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 18, color: rsiTheme.muted, letterSpacing: 1.5 }}>
              36-TURN EXACT-DETAIL RECALL (S2)
            </div>
            <div style={{ marginTop: 32 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 24, fontWeight: 600 }}>
                <span>qi-memory (Small-to-Big)</span>
                <span style={{ color: rsiTheme.emerald }}>{Math.round(qiBar)}%</span>
              </div>
              <div style={{ height: 18, borderRadius: 999, background: "#1e293b", marginTop: 12, overflow: "hidden" }}>
                <div style={{ width: `${qiBar}%`, height: "100%", background: rsiTheme.emerald, borderRadius: 999 }} />
              </div>
            </div>
            <div style={{ marginTop: 32 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 24, color: rsiTheme.muted }}>
                <span>Naive flat summary</span>
                <span>0%</span>
              </div>
              <div style={{ height: 18, borderRadius: 999, background: "#1e293b", marginTop: 12 }} />
            </div>
            <div
              style={{
                marginTop: 36,
                paddingTop: 22,
                borderTop: `1px solid ${rsiTheme.cardBorder}`,
                display: "flex",
                justifyContent: "space-between",
                fontFamily: rsiTheme.fontMono,
                fontSize: 18,
                color: rsiTheme.muted,
              }}
            >
              <span>Cross-session leak: <strong style={{ color: rsiTheme.emerald }}>0%</strong></span>
              <span>Token cap: <strong style={{ color: rsiTheme.cyan }}>435 / 1200</strong></span>
            </div>
          </div>
        </div>

        <div style={{ height: 10 }} />
      </AbsoluteFill>
    </SceneBackdrop>
  );
};

export const Scene4Knowledge: React.FC<{ readonly durationInFrames: number }> = ({ durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = sceneFade(frame, durationInFrames);
  const confirmedCount = frame < 95 ? 1 : frame < 155 ? 2 : 3;
  const promoted = confirmedCount === 3;

  return (
    <SceneBackdrop accent={rsiTheme.violet}>
      <AbsoluteFill style={{ opacity, padding: "88px 120px", justifyContent: "space-between" }}>
        <div style={fadeInUp(frame, fps, 4)}>
          <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 20, color: rsiTheme.violet, letterSpacing: 2.5 }}>
            03 · SOFT-ASSET RSI KNOWLEDGE GRAPH
          </div>
          <div style={{ fontSize: 56, fontWeight: 700, letterSpacing: -1.5, marginTop: 10 }}>
            Strict quality gates. Anti-echo-chamber. Immutable facts.
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 36 }}>
          <div
            style={{
              ...fadeInUp(frame, fps, 24),
              padding: 36,
              borderRadius: 24,
              background: rsiTheme.card,
              border: `1px solid ${promoted ? rsiTheme.emerald : rsiTheme.violet}66`,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontFamily: rsiTheme.fontMono, fontSize: 18, color: rsiTheme.violet }}>
                ANTI-ECHO-CHAMBER PROMOTION
              </span>
              <span
                style={{
                  fontFamily: rsiTheme.fontMono,
                  fontSize: 22,
                  fontWeight: 700,
                  color: promoted ? rsiTheme.emerald : rsiTheme.amber,
                }}
              >
                {confirmedCount} / 3 {promoted ? "VALIDATED" : "DRAFT"}
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 26 }}>
              {[
                { label: "Session A · independent produced", ok: true, showAt: 30 },
                { label: "Session B · recalled → echoed back", ok: false, showAt: 65 },
                { label: "Session C · REFINES ancestor recalled", ok: false, showAt: 90 },
                { label: "Session D · independent produced", ok: true, showAt: 115 },
                { label: "Session E · independent produced", ok: true, showAt: 155 },
              ].map((item) => {
                const vis = interpolate(frame, [item.showAt, item.showAt + 14], [0, 1], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                });
                return (
                  <div
                    key={item.label}
                    style={{
                      opacity: vis,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "13px 18px",
                      borderRadius: 12,
                      background: item.ok ? rsiTheme.emeraldSoft : rsiTheme.roseSoft,
                      border: `1px solid ${item.ok ? rsiTheme.emerald : rsiTheme.rose}44`,
                      fontSize: 20,
                    }}
                  >
                    <span>{item.label}</span>
                    <span style={{ fontFamily: rsiTheme.fontMono, fontSize: 16, fontWeight: 700, color: item.ok ? rsiTheme.emerald : rsiTheme.rose }}>
                      {item.ok ? "+1 VOTE" : "BLOCKED"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div
            style={{
              ...fadeInUp(frame, fps, 175),
              padding: 36,
              borderRadius: 24,
              background: rsiTheme.card,
              border: `1px solid ${rsiTheme.amber}66`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            }}
          >
            <div>
              <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 18, color: rsiTheme.amber }}>
                FACT IMMUTABILITY SHIELD
              </div>
              <div style={{ fontSize: 32, fontWeight: 700, marginTop: 14 }}>
                Models can never overwrite verified facts.
              </div>
              <div
                style={{
                  marginTop: 26,
                  padding: 20,
                  borderRadius: 14,
                  background: "rgba(15,23,42,0.85)",
                  border: `1px solid ${rsiTheme.cardBorder}`,
                  fontFamily: rsiTheme.fontMono,
                  fontSize: 18,
                  lineHeight: 1.65,
                }}
              >
                <div style={{ color: rsiTheme.rose }}>✗ Dreaming proposes SUPERSEDES on [fact]</div>
                <div style={{ color: rsiTheme.amber, marginTop: 8 }}>↳ Code guard blocks mutation</div>
                <div style={{ color: rsiTheme.cyan, marginTop: 8 }}>↳ Writes CONFLICTS_WITH + arbitration_queue</div>
                <div style={{ color: rsiTheme.emerald, marginTop: 8 }}>✓ Explicit user correction supersedes cleanly</div>
              </div>
            </div>

            <div style={{ fontFamily: rsiTheme.fontMono, fontSize: 17, color: rsiTheme.muted, marginTop: 22 }}>
              Background Dreaming · Explicit-Dissatisfaction-Only Immediate Trigger · Zero Manual Precipitate Button
            </div>
          </div>
        </div>

        <div style={{ height: 10 }} />
      </AbsoluteFill>
    </SceneBackdrop>
  );
};
