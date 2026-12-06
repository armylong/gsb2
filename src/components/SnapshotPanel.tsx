import { useMemo } from 'react';
import type { Snapshot } from '../state/state.ts';
import { buildTimeline } from '../model/timeline.ts';
import { pressedAfterEvents } from '../model/timeline.ts';
import { fullScan, summarize } from '../model/matrix.ts';
import type { MatrixConfig } from '../model/types.ts';

interface Props {
  config: MatrixConfig;
  events: Snapshot['events'];
  snapshots: (Snapshot | null)[];
  onSave: (slot: number, label: string) => void;
  onClear: (slot: number) => void;
}

/** A/B 快照：同一组按键在两次元件配置下的结果对照 */
export function SnapshotPanel({ config, events, snapshots, onSave, onClear }: Props) {
  const current = useMemo(() => evaluate(config, events), [config, events]);
  const sameEvents = (s: Snapshot | null) =>
    !!s &&
    s.events.length === events.length &&
    s.events.every((e, i) => e.keyId === events[i].keyId && e.type === events[i].type);

  return (
    <div className="panel">
      <div className="panel-title">
        两次结果对照（A/B 快照）
        <span className="hint">改完元件后存一份，用同一组按键区分多读 / 漏读 / 正常</span>
      </div>

      <div className="snap-grid">
        <div className="snap-col snap-current">
          <div className="snap-head">当前配置</div>
          <SummaryBody label="未保存" result={current} highlight={false} />
          <button type="button" className="btn btn-primary" onClick={() => onSave(0, '快照 A')}>存为快照 A</button>
        </div>
        {snapshots.map((s, slot) => (
          <div key={slot} className={`snap-col ${s ? '' : 'snap-empty'}`}>
            <div className="snap-head">
              {s?.label ?? `快照 ${slot === 0 ? 'A' : 'B'}`}
              {s && !sameEvents(s) && <span className="warn">按键序列已不同，仅供参考</span>}
            </div>
            {s ? (
              <>
                <SnapshotBody snapshot={s} dims={config.dims} />
                <div className="io-row">
                  <button type="button" className="btn" onClick={() => onSave(slot, s.label)}>更新</button>
                  <button type="button" className="btn" onClick={() => onClear(slot)}>清除</button>
                </div>
              </>
            ) : (
              <>
                <p className="hint">尚未保存。调整元件后点“存为快照”，可与当前结果并排对照。</p>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onSave(slot, slot === 0 ? '快照 A' : '快照 B')}
                >
                  存为快照 {slot === 0 ? 'A' : 'B'}
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

interface EvalResult {
  pressed: string[];
  read: string[];
  normal: string[];
  ghost: string[];
  missed: string[];
}

function evaluate(config: MatrixConfig, events: Snapshot['events']): EvalResult {
  const pressed = pressedAfterEvents(events);
  const { readSet } = fullScan(config.dims, config.components, pressed);
  const s = summarize(pressed, readSet);
  return {
    pressed: [...pressed].sort(),
    read: [...readSet].sort(),
    normal: s.normal.sort(),
    ghost: s.ghost.sort(),
    missed: s.missed.sort(),
  };
}

function SnapshotBody({ snapshot, dims }: { snapshot: Snapshot; dims: MatrixConfig['dims'] }) {
  // 用该快照自己的时间轴末态评估，保证与当时单步跑完的结果同源
  const tl = buildTimeline(dims, snapshot.components, snapshot.events);
  const last = tl.entries[tl.entries.length - 1];
  const s = summarize(last.pressed, last.lastRead);
  const result: EvalResult = {
    pressed: [...last.pressed].sort(),
    read: [...last.lastRead].sort(),
    normal: s.normal.sort(),
    ghost: s.ghost.sort(),
    missed: s.missed.sort(),
  };
  return <SummaryBody label={componentLabel(snapshot.components.global)} result={result} highlight />;
}

function componentLabel(global: string): string {
  if (global === 'none') return '裸开关';
  if (global === 'diode-r2c') return '行→列二极管';
  return '列→行二极管';
}

function SummaryBody({ label, result, highlight }: { label: string; result: EvalResult; highlight: boolean }) {
  return (
    <div className={`snap-body ${highlight ? '' : 'is-current'}`}>
      <div className="snap-line"><span>全局元件</span><b>{label}</b></div>
      <div className="snap-line"><span>按住</span><b>{result.pressed.join('、') || '—'}</b></div>
      <div className="snap-line snap-normal"><span>正常</span><b>{result.normal.join('、') || '—'}</b></div>
      <div className={`snap-line ${result.ghost.length ? 'snap-hot' : ''}`}><span>多读</span><b>{result.ghost.join('、') || '—'}</b></div>
      <div className={`snap-line ${result.missed.length ? 'snap-hot' : ''}`}><span>漏读</span><b>{result.missed.join('、') || '—'}</b></div>
    </div>
  );
}
