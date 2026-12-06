import type { TimelineData } from '../model/timeline.ts';
import { totalMicroSteps, entryCellToMicro } from '../model/timeline.ts';
import type { KeyEvent } from '../model/types.ts';

interface Props {
  timeline: TimelineData;
  entryIndex: number;
  cellCursor: number;
  playing: boolean;
  speed: number;
  onMicro: (micro: number) => void;
  onTogglePlay: () => void;
  onSpeed: (speed: number) => void;
  onGotoScan: (scanSeq: number) => void;
  onGotoEvent: (eventSeq: number) => void;
}

const SPEEDS = [1, 2, 4];

/** 可暂停的按下/松开序列 + 扫描分步控制，可跳到任意事件或任意一遍扫描 */
export function TimelineControls({
  timeline,
  entryIndex,
  cellCursor,
  playing,
  speed,
  onMicro,
  onTogglePlay,
  onSpeed,
  onGotoScan,
  onGotoEvent,
}: Props) {
  const totalMicro = totalMicroSteps(timeline);
  const currentMicro = entryCellToMicro(timeline, entryIndex, cellCursor);
  const scanCount = timeline.events.length + 1;

  return (
    <div className="panel">
      <div className="panel-title">
        时间轴（可暂停 / 跳转）
        <span className="hint">每个事件后自动完整扫描一遍；扫描内部还可逐格推进</span>
      </div>

      <div className="transport">
        <button type="button" onClick={() => onMicro(0)} title="回到开头">⏮</button>
        <button type="button" onClick={() => onMicro(Math.max(0, currentMicro - 1))} title="后退一步">◀</button>
        <button type="button" className="play-btn" onClick={onTogglePlay}>
          {playing ? '⏸ 暂停' : '▶ 播放'}
        </button>
        <button type="button" onClick={() => onMicro(Math.min(totalMicro - 1, currentMicro + 1))} title="前进一步">▶</button>
        <button type="button" onClick={() => onMicro(totalMicro - 1)} title="跳到结尾">⏭</button>
        <div className="speed-group">
          速度
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              className={speed === s ? 'chip chip-on' : 'chip'}
              onClick={() => onSpeed(s)}
            >
              {s}×
            </button>
          ))}
        </div>
      </div>

      <input
        className="scrub"
        type="range"
        min={0}
        max={totalMicro - 1}
        value={currentMicro}
        onChange={(e) => onMicro(Number(e.target.value))}
        aria-label="时间轴拖动"
      />

      <div className="jump-row">
        <label>
          跳到第
          <select
            value={Math.floor(entryIndex / 2)}
            onChange={(e) => onGotoScan(Number(e.target.value))}
          >
            {Array.from({ length: scanCount }, (_, i) => (
              <option key={i} value={i}>#{i + 1}</option>
            ))}
          </select>
          遍扫描
        </label>
        <label>
          跳到事件
          <select
            value={entryIndex >= 1 && timeline.entries[entryIndex]?.kind === 'event'
              ? timeline.entries[entryIndex].eventSeq
              : Math.max(0, Math.ceil(entryIndex / 2) - 1)}
            onChange={(e) => onGotoEvent(Number(e.target.value))}
            disabled={timeline.events.length === 0}
          >
            {timeline.events.map((ev: KeyEvent, i: number) => (
              <option key={i} value={i}>
                #{i + 1} {ev.type === 'down' ? '按下' : '松开'} {ev.keyId}
              </option>
            ))}
          </select>
        </label>
      </div>

      <ol className="event-list">
        {timeline.entries.map((e) => (
          <li
            key={e.index}
            className={`event-item event-${e.kind} ${e.index === entryIndex ? 'event-current' : ''}`}
          >
            <span className="event-index">{e.index}</span>
            {e.kind === 'scan' ? (
              <button type="button" onClick={() => onGotoScan(e.scanSeq!)}>{e.label}</button>
            ) : (
              <button type="button" onClick={() => onGotoEvent(e.eventSeq!)}>{e.label}</button>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
