import { Composition } from "remotion";
import { PiShowcase } from "./PiShowcase";
import { QiRsiIntro } from "./rsi/QiRsiIntro";
import { RSI_FPS, RSI_TOTAL_DURATION_FRAMES } from "./rsi/rsiTheme";
import { video } from "./lib/theme";

export const Root: React.FC = () => {
  const clipFrames = [12.4, 12.6, 9].map((d) => Math.ceil(d * video.fps) + 15);
  const totalDuration = 3 * video.fps + clipFrames.reduce((a, b) => a + b, 0) + 3 * video.fps;

  return (
    <>
      <Composition
        id="PiShowcase"
        component={PiShowcase}
        durationInFrames={totalDuration}
        fps={video.fps}
        width={video.width}
        height={video.height}
      />
      <Composition
        id="QiRsiIntro"
        component={QiRsiIntro}
        durationInFrames={RSI_TOTAL_DURATION_FRAMES}
        fps={RSI_FPS}
        width={video.width}
        height={video.height}
        defaultProps={{ audioFile: "" }}
      />
    </>
  );
};
