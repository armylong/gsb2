interface PlaybackBarProps {
  fps: number;
  frameCount: number;
  frame: number;
  playing: boolean;
  loopStart: number;
  loopTimes: number;
  loopsLeft: number;
  onFpsChange: (fps: number) => void;
  onLoopStartChange: (frame: number) => void;
  onLoopTimesChange: (times: number) => void;
  onPlay: () => void;
  onStop: () => void;
}

const FPS_OPTIONS = [8, 12, 15, 24];

/** 播放控制：从指定帧起循环检查 N 遍；换帧率只改秒数，不动帧与画的关系 */
export function PlaybackBar(props: PlaybackBarProps) {
  const {
    fps, frameCount, frame, playing, loopStart, loopTimes, loopsLeft,
    onFpsChange, onLoopStartChange, onLoopTimesChange, onPlay, onStop,
  } = props;

  return (
    <div className="playback-bar">
      <div className="playback-group">
        {!playing ? (
          <button className="btn btn-primary" onClick={onPlay}>
            ▶ 从第 {loopStart + 1} 帧循环检查
          </button>
        ) : (
          <button className="btn" onClick={onStop}>
            ■ 停在第 {frame + 1} 帧
          </button>
        )}
        {playing && loopsLeft > 0 && (
          <span className="loop-badge">剩余 {loopsLeft} 遍</span>
        )}
      </div>

      <div className="playback-group">
        <label>
          循环起点
          <input
            type="number"
            min={1}
            max={frameCount}
            value={loopStart + 1}
            onChange={(e) => onLoopStartChange(Math.min(Math.max(Number(e.target.value) - 1, 0), frameCount - 1))}
          />
          帧
        </label>
        <label>
          检查遍数
          <select
            value={loopTimes}
            onChange={(e) => onLoopTimesChange(Number(e.target.value))}
          >
            <option value={1}>1 遍</option>
            <option value={2}>2 遍</option>
            <option value={3}>3 遍</option>
            <option value={5}>5 遍</option>
            <option value={Infinity}>一直循环</option>
          </select>
        </label>
        <label>
          帧率
          <select value={fps} onChange={(e) => onFpsChange(Number(e.target.value))}>
            {FPS_OPTIONS.map((f) => (
              <option key={f} value={f}>{f} fps</option>
            ))}
          </select>
        </label>
        <span className="time-readout">
          当前 {frame + 1} 帧 = {(frame / fps).toFixed(2)} 秒 ｜ 整片 {(frameCount / fps).toFixed(2)} 秒
        </span>
      </div>
    </div>
  );
}
