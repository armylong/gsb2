import { formatClock, formatDuration } from "../sim/engine";
import type { RecordedOp, Scenario, SignConfig, SimSnapshot } from "../sim/types";

interface Props {
  scenario: Scenario;
  snapshot: SimSnapshot;
  configs: SignConfig[];
  ops: RecordedOp[];
  onPower: (signId: string, on: boolean) => void;
  onSeek: (t: number) => void;
}

const KIND_LABEL = {
  dispatch: "发稿",
  start: "开始刷新",
  complete: "换完",
  "power-off": "断电",
  "power-on": "恢复供电",
  abort: "中断作废",
  expire: "过期",
  overlap: "版面重叠",
} as const;

export function Timeline({ scenario, snapshot, configs, ops, onPower, onSeek }: Props) {
  const events = snapshot.events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.at <= snapshot.now)
    .sort((a, b) => a.e.at - b.e.at || a.i - b.i)
    .map(({ e }) => e)
    .reverse();
  const progress = (snapshot.now - scenario.startAt) / scenario.durationMs;
  const queued = snapshot.signs.reduce((n, s) => n + s.queue.length, 0);
  const busy = snapshot.signs.filter((s) => s.active).length;

  return (
    <section className="panel timeline">
      <div className="panel__head">
        <h2>事件与操作</h2>
        <span className="hint">
          排队 {queued} · 刷新中 {busy} · 操作 {ops.length}
        </span>
      </div>

      <div className="timeline__bar">
        <span style={{ width: `${Math.min(100, progress * 100)}%` }} />
      </div>

      <div className="power-row">
        {configs.map((config) => {
          const sign = snapshot.signs.find((s) => s.config.id === config.id)!;
          return (
            <div key={config.id} className="power-row__item">
              <span>{config.name}</span>
              <button
                type="button"
                className={sign.power ? "switch switch--on" : "switch switch--off"}
                onClick={() => onPower(config.id, !sign.power)}
              >
                {sign.power ? "供电中 · 点此断电" : "已断电 · 点此恢复"}
              </button>
            </div>
          );
        })}
      </div>

      <ol className="events">
        {events.length === 0 && <li className="muted">还没有事件。点播放或发一版稿。</li>}
        {events.map((e, i) => (
          <li key={`${e.at}-${i}`} className={`event event--${e.kind}`}>
            <button type="button" className="event__time" onClick={() => onSeek(e.at)}>
              {formatClock(e.at)}
            </button>
            <span className="event__kind">{KIND_LABEL[e.kind]}</span>
            <span className="event__msg">{e.message}</span>
          </li>
        ))}
      </ol>

      {ops.length > 0 && (
        <details className="ops">
          <summary>
            操作回放记录（{ops.length} 条，含剧本与手动，重播即按此顺序）
          </summary>
          <ul>
            {ops.map((op) => (
              <li key={op.seq}>
                <span>{formatClock(op.at)}</span>
                <span className="ops__src">
                  {op.source === "script" ? "剧本" : "手动"}
                </span>
                {op.kind === "dispatch" ? (
                  <span>
                    发稿『{op.input.content.title}』→{" "}
                    {op.input.targets.map((id) => configs.find((c) => c.id === id)?.name).join("、")}
                    （有效 {formatDuration(op.input.ttlMs)}）
                  </span>
                ) : (
                  <span>
                    {configs.find((c) => c.id === op.signId)?.name} {op.on ? "恢复供电" : "断电"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
