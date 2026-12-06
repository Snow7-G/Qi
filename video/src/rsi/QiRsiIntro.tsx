// P-0001, D-0001, F-0004
import React from "react";
import { AbsoluteFill, Audio, Sequence, Series, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { DEFAULT_RSI_SCENES, RSI_FPS, rsiTheme } from "./rsiTheme";
import { Scene1Hook, Scene2Planes } from "./ScenesPart1";
import { Scene3Memory, Scene4Knowledge } from "./ScenesPart2";
import { Scene5Benchmarks, Scene6Closing } from "./ScenesPart3";

export interface QiRsiIntroProps {
  readonly audioFile?: string;
}

const ProgressBar: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const pct = Math.min(100, (frame / Math.max(1, durationInFrames - 1)) * 100);
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: 4,
        background: "rgba(148, 163, 184, 0.14)",
      }}
    >
      <div
        style={{
          width: `${pct}%`,
          height: "100%",
          background: `linear-gradient(90deg, ${rsiTheme.violet}, ${rsiTheme.emerald})`,
        }}
      />
    </div>
  );
};

export const QiRsiIntro: React.FC<QiRsiIntroProps> = () => {
  const d = DEFAULT_RSI_SCENES.map((s) => Math.round(s.durationSec * RSI_FPS));

  const scenes = [
    <Scene1Hook key="s1" durationInFrames={d[0]!} />,
    <Scene2Planes key="s2" durationInFrames={d[1]!} />,
    <Scene3Memory key="s3" durationInFrames={d[2]!} />,
    <Scene4Knowledge key="s4" durationInFrames={d[3]!} />,
    <Scene5Benchmarks key="s5" durationInFrames={d[4]!} />,
    <Scene6Closing key="s6" durationInFrames={d[5]!} />,
  ];

  return (
    <AbsoluteFill style={{ backgroundColor: rsiTheme.bg }}>
      <Series>
        {DEFAULT_RSI_SCENES.map((meta, idx) => (
          <Series.Sequence key={meta.id} durationInFrames={d[idx]!}>
            {scenes[idx]}
            <Sequence from={6}>
              <Audio src={staticFile(meta.audioFile)} />
            </Sequence>
          </Series.Sequence>
        ))}
      </Series>
      <ProgressBar />
    </AbsoluteFill>
  );
};
