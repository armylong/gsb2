import { CutEntry, fmt, Gap, Strip } from '../lib/geometry';
import { FragmentationDemo, UnfilledItem } from '../lib/solver';

interface CutPanelProps {
  cutLists: { strip: Strip; cuts: CutEntry[] }[];
  gapReport: { strip: Strip; gaps: { gap: Gap; capacity: number }[] }[];
  unfilled: UnfilledItem[];
  demos: FragmentationDemo[];
  typeName: (id: string) => string;
  stripName: (id: string) => string;
  highlight: { stripId: string; pos: number } | null;
  onHighlight: (h: { stripId: string; pos: number } | null) => void;
}

export function CutPanel(p: CutPanelProps) {
  const totalCuts = p.cutLists.reduce((n, x) => n + x.cuts.length, 0);
  return (
    <div className="panel">
      <h2>
        切割清单
        <span className="tag">按每根纸条读 · 点击条目在原图定位切线（共 {totalCuts} 刀）</span>
      </h2>
      {totalCuts === 0 && <div className="empty-note">还没有摆放段，清单为空。</div>}
      {p.cutLists.map(({ strip, cuts }) =>
        cuts.length === 0 ? null : (
          <div key={strip.id} className="cut-group">
            <h3>
              {strip.name}（总长 {fmt(strip.length)}，{cuts.length} 刀）
            </h3>
            {cuts.map((c) => {
              const active = p.highlight?.stripId === strip.id && p.highlight.pos === c.pos;
              return (
                <div
                  key={c.id}
                  className="cut-item"
                  style={active ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)' } : undefined}
                  onMouseEnter={() => p.onHighlight({ stripId: strip.id, pos: c.pos })}
                  onMouseLeave={() => p.onHighlight(null)}
                  onClick={() => {
                    const el = document.getElementById(`strip-card-${strip.id}`);
                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    p.onHighlight({ stripId: strip.id, pos: c.pos });
                  }}
                >
                  <span className="no">切{c.ordinal}</span>
                  <span>
                    位置 <b>{fmt(c.pos)}</b>
                    <span className={`kind ${c.kind}`}>{c.kind === 'shared' ? '共享/边缘切口' : '缺口分离刀'}</span>
                    <div className="hint">{c.note}</div>
                  </span>
                </div>
              );
            })}
          </div>
        ),
      )}
    </div>
  );
}

export function GapReportPanel(p: CutPanelProps) {
  return (
    <div className="panel">
      <h2>
        未用连续长料
        <span className="tag">凑不齐时，已摆出的可行部分全部保留</span>
      </h2>

      {p.demos.length > 0 && (
        <>
          {p.demos.map((d, i) => (
            <div key={i} className="demo-box">
              <strong>⚠ 总量够、实际装不下：</strong>
              {p.stripName(d.stripId)} 的未用空档加起来有 <b>{fmt(d.totalCapacity)}</b>，看似能放「
              {p.typeName(d.typeId)}」（净长 {fmt(d.segmentLength)}），但条子被切成 {d.gapCount}{' '}
              段空档，最大的一段也只有 <b>{fmt(d.maxGapCapacity)}</b>，没有任何单独空档放得下一整段。
            </div>
          ))}
        </>
      )}

      {p.unfilled.length > 0 && (
        <div className="demo-box" style={{ background: 'var(--warn-soft)' }}>
          <strong>仍缺：</strong>
          {p.unfilled.map((u) => `${p.typeName(u.typeId)} ×${u.qty}`).join('，')}
        </div>
      )}

      {p.gapReport.map(({ strip, gaps }) => (
        <div key={strip.id} className="cut-group">
          <h3>
            {strip.name}
            {gaps.length === 0 && <span className="pill idle" style={{ marginLeft: 8 }}>无空档</span>}
          </h3>
          {gaps.map(({ gap, capacity }, i) => (
            <div key={i} className="gap-line">
              <span>
                {fmt(gap.start)} ~ {fmt(gap.end)}
                <span className="hint">
                  （宽 {fmt(gap.end - gap.start)}
                  {gap.left === 'segment' || gap.right === 'segment'
                    ? `，扣切口后`
                    : '，端点/缺口边缘免切口'}
                  ）
                </span>
              </span>
              <span className="cap">可放净长 {fmt(capacity)}</span>
            </div>
          ))}
        </div>
      ))}
      <p className="hint" style={{ marginBottom: 0 }}>
        「可放净长」已扣除段间共享切口；贴不可用区的分离刀落在缺口内，不占用这里的长度。
      </p>
    </div>
  );
}
