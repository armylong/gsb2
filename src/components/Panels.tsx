import { useState } from 'react';
import { fmt, SegmentType } from '../lib/geometry';

interface Props {
  types: SegmentType[];
  placed: Record<string, number>;
  colors: string[];
  selectedTypeId: string | null;
  onSelect: (id: string) => void;
  onChange: (index: number, patch: Partial<SegmentType>) => void;
}

export function DemandPanel({ types, placed, colors, selectedTypeId, onSelect, onChange }: Props) {
  return (
    <div className="panel">
      <h2>
        四种段长需求
        <span className="tag">点一行选中，再去纸条空档上摆放</span>
      </h2>
      <div className="type-row" style={{ color: 'var(--muted)', fontSize: 12.5 }}>
        <span />
        <span>名称</span>
        <span>段长</span>
        <span>数量</span>
        <span>进度</span>
      </div>
      {types.map((t, i) => {
        const done = placed[t.id] ?? 0;
        const state = done >= t.qty ? 'ok' : done > 0 ? 'partial' : 'idle';
        const selected = selectedTypeId === t.id;
        return (
          <div
            key={t.id}
            className="type-row"
            style={{
              cursor: 'pointer',
              background: selected ? 'var(--accent-soft)' : undefined,
              borderRadius: 8,
              outline: selected ? '2px solid var(--accent)' : undefined,
            }}
            onClick={() => onSelect(t.id)}
          >
            <span className="type-swatch" style={{ background: colors[i] }} />
            <input
              type="text"
              value={t.name}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onChange(i, { name: e.target.value })}
            />
            <label className="field">
              <input
                type="number"
                min={0}
                step={0.5}
                value={t.length}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => onChange(i, { length: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <input
                type="number"
                min={0}
                value={t.qty}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => onChange(i, { qty: Math.max(0, Number(e.target.value)) })}
              />
            </label>
            <span className={`pill ${state === 'ok' ? '' : state === 'partial' ? 'short' : 'idle'}`}>
              {done}/{t.qty}
            </span>
          </div>
        );
      })}
      <p className="hint" style={{ marginBottom: 0 }}>
        进度按实际摆出的段数立即更新；超过需求的摆放会标红提示。
      </p>
    </div>
  );
}

interface StripMgrProps {
  strips: { id: string; name: string; length: number; blocked: { id: string; start: number; end: number }[] }[];
  kerf: number;
  onKerf: (k: number) => void;
  onAddStrip: () => void;
  onRemoveStrip: (id: string) => void;
  onLength: (id: string, len: number) => void;
  onRename: (id: string, name: string) => void;
  onAddBlocked: (id: string, start: number, end: number) => void;
  onRemoveBlocked: (stripId: string, zoneId: string) => void;
}

export function StripManager(p: StripMgrProps) {
  const [drafts, setDrafts] = useState<Record<string, { start: string; end: string }>>({});
  return (
    <div className="panel">
      <h2>
        纸条与切口
        <span className="tag">课堂自定义长度</span>
      </h2>
      <div className="row" style={{ marginBottom: 12 }}>
        <label className="field">
          切口宽度 kerf
          <input type="number" min={0} step={0.2} value={p.kerf} onChange={(e) => p.onKerf(Number(e.target.value))} />
        </label>
        <span className="hint">相邻两段共享一个切口；条子现成端点免切</span>
      </div>

      {p.strips.map((s) => {
        const draft = drafts[s.id] ?? { start: '', end: '' };
        return (
          <div key={s.id} style={{ borderTop: '1px solid var(--line)', paddingTop: 10, marginTop: 10 }}>
            <div className="row">
              <input type="text" value={s.name} onChange={(e) => p.onRename(s.id, e.target.value)} />
              <label className="field">
                总长
                <input
                  type="number"
                  min={1}
                  value={s.length}
                  onChange={(e) => p.onLength(s.id, Number(e.target.value))}
                />
              </label>
              {p.strips.length > 1 && (
                <button className="small-btn danger" onClick={() => p.onRemoveStrip(s.id)}>
                  删除条
                </button>
              )}
            </div>
            {s.blocked.length > 0 && (
              <div className="zone-editor">
                {s.blocked.map((z) => (
                  <span key={z.id} className="pill idle">
                    不可用 {fmt(z.start)}~{fmt(z.end)}
                    <button
                      className="small-btn ghost"
                      style={{ marginLeft: 4 }}
                      onClick={() => p.onRemoveBlocked(s.id, z.id)}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="zone-editor">
              加不可用区：
              <input
                type="number"
                placeholder="起"
                style={{ width: 60 }}
                value={draft.start}
                onChange={(e) => setDrafts((d) => ({ ...d, [s.id]: { ...draft, start: e.target.value } }))}
              />
              <span>~</span>
              <input
                type="number"
                placeholder="止"
                style={{ width: 60 }}
                value={draft.end}
                onChange={(e) => setDrafts((d) => ({ ...d, [s.id]: { ...draft, end: e.target.value } }))}
              />
              <button
                className="small-btn"
                onClick={() => {
                  const start = Number(draft.start);
                  const end = Number(draft.end);
                  if (Number.isFinite(start) && Number.isFinite(end) && end > start && start >= 0 && end <= s.length) {
                    p.onAddBlocked(s.id, start, end);
                    setDrafts((d) => ({ ...d, [s.id]: { start: '', end: '' } }));
                  }
                }}
              >
                添加
              </button>
            </div>
          </div>
        );
      })}
      <div style={{ marginTop: 12 }}>
        <button onClick={p.onAddStrip}>＋ 再加一根纸条</button>
      </div>
    </div>
  );
}
