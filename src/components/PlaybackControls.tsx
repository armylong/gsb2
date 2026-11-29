interface PlaybackControlsProps {
  globalBeat: number;
  totalBeats: number;
  frameLabel: string;
  playing: boolean;
  onlyFour: boolean;
  speed: number;
  onPlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onFirst: () => void;
  onLast: () => void;
  onSeek: (globalBeat: number) => void;
  onToggleFour: (v: boolean) => void;
  onSpeed: (bpm: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onReset: () => void;
}

export function PlaybackControls(p: PlaybackControlsProps) {
  return (
    <>
      <div className="group">
        <button onClick={p.onFirst} title="回到开头">⏮</button>
        <button onClick={p.onPrev} disabled={p.globalBeat <= 1} title="上一拍(←)">◀</button>
        <button className="primary" onClick={p.onPlayPause}>
          {p.playing ? '暂停' : '播放'}
        </button>
        <button onClick={p.onNext} disabled={p.globalBeat >= p.totalBeats} title="下一拍(→)">▶</button>
        <button onClick={p.onLast} title="到最后一拍">⏭</button>
      </div>
      <div className="group">
        <label>第</label>
        <input
          type="number"
          min={1}
          max={p.totalBeats}
          value={p.globalBeat}
          onChange={(e) => p.onSeek(Math.max(1, Math.min(p.totalBeats, Number(e.target.value) || 1)))}
          style={{ width: 56 }}
        />
        <label>/ {p.totalBeats} 拍 · {p.frameLabel}</label>
      </div>
      <div className="group">
        <label>
          <input type="checkbox" checked={p.onlyFour} onChange={(e) => p.onToggleFour(e.target.checked)} />
          只看四拍
        </label>
      </div>
      <div className="group">
        <label>慢速逐拍</label>
        <select value={p.speed} onChange={(e) => p.onSpeed(Number(e.target.value))}>
          <option value={120}>正常 120</option>
          <option value={60}>慢 60</option>
          <option value={30}>很慢 30</option>
        </select>
        <span className="muted small">BPM</span>
      </div>
      <div className="group">
        <button onClick={p.onUndo} disabled={!p.canUndo} title="撤回(站位与中途站一起恢复,Ctrl+Z)">撤回</button>
        <button onClick={p.onRedo} disabled={!p.canRedo} title="重做(Ctrl+Shift+Z)">重做</button>
        <button className="danger" onClick={p.onReset}>恢复示例</button>
      </div>
    </>
  );
}
