import type { ReactNode } from 'react';
import {
  GEARS,
  GEAR_ORDER,
  PRESET_PAIRS,
  SAMPLES,
  fmt,
  measureSamplePair,
  sampleById,
  type Branch,
  type CustomPair,
  type Draft,
  type GearId,
} from '../pantograph/model';
import type { LayerState, LogEntry, ViewMode } from '../pantograph/ui-types';

interface PanelProps {
  gearId: GearId;
  branch: Branch;
  penDown: boolean;
  view: ViewMode;
  layers: LayerState;
  currentStrokeCount: number;
  currentPointCount: number;
  oldDraft: Draft | null;
  outputTarget: 'current' | 'old';
  selectedSampleIds: string[];
  customPairs: CustomPair[];
  boundaryMarkCount: number;
  shiftPrevId: GearId | null;
  logs: LogEntry[];
  canUndo: boolean;
  onSelectGear: (id: GearId) => void;
  onTogglePen: () => void;
  onSwitchBranch: () => void;
  onSetView: (v: ViewMode) => void;
  onToggleLayer: (key: keyof LayerState) => void;
  onArchive: () => void;
  onUndo: () => void;
  onClearCurrent: () => void;
  onClearMarks: () => void;
  onDismissShift: () => void;
  onSelectOutputTarget: (t: 'current' | 'old') => void;
  onPickSamples: (ids: [string, string]) => void;
  onSaveCurrentPair: () => void;
  onRemoveCustomPair: (id: string) => void;
  onExport: () => void;
  exportInfo: { segments: number; widthMm: number; heightMm: number } | null;
}

function Card({ title, icon, children, accent }: { title: string; icon: string; children: ReactNode; accent?: string }) {
  return (
    <section className="card">
      <h2 className="card-title">
        <span className="card-icon" aria-hidden>{icon}</span>
        {title}
        {accent && <span className="card-accent" style={{ background: accent }} />}
      </h2>
      <div className="card-body">{children}</div>
    </section>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: () => void; label: string; hint?: string }) {
  return (
    <label className="toggle-row">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span className="toggle-track" aria-hidden><span className="toggle-thumb" /></span>
      <span className="toggle-label">{label}{hint && <em>{hint}</em>}</span>
    </label>
  );
}

const LAYER_LABELS: { key: keyof LayerState; label: string }[] = [
  { key: 'template', label: '底图与采样点' },
  { key: 'input', label: '当前原笔迹（蓝）' },
  { key: 'output', label: '当前出图笔迹（红）' },
  { key: 'oldDraft', label: '旧稿对照（紫）' },
  { key: 'mechanism', label: '四杆机构与接点' },
  { key: 'reach', label: '可达边界环' },
  { key: 'measure', label: '测量标注' },
  { key: 'ghostBranch', label: '另一姿态虚影' },
];

export default function Panel(p: PanelProps) {
  const gear = GEARS[p.gearId];
  const selectedPair = p.selectedSampleIds.length === 2
    ? measureSamplePair(p.selectedSampleIds[0], p.selectedSampleIds[1], gear.k)
    : null;

  return (
    <aside className="sidebar">
      {/* 1. 档位 */}
      <Card title="档位选择（两档放大 · 一档缩小）" icon="⚙️">
        <div className="gear-grid">
          {GEAR_ORDER.map((id) => {
            const g = GEARS[id];
            const active = id === p.gearId;
            return (
              <button
                key={id}
                type="button"
                className={`gear-btn ${active ? 'active' : ''}`}
                style={active ? { borderColor: g.accent, boxShadow: `0 0 0 2px ${g.accent}33`, background: g.soft } : undefined}
                onClick={() => p.onSelectGear(id)}
                aria-pressed={active}
              >
                <span className="gear-label">{g.label}</span>
                <span className="gear-k" style={{ color: g.accent }}>{g.k.toFixed(2)}×</span>
                <span className="gear-ratio">{g.ratioText}</span>
                <span className="gear-hole">{g.hole}</span>
              </button>
            );
          })}
        </div>
        <p className="gear-desc">{gear.description}</p>
        <dl className="spec-grid">
          <div><dt>杆1 / 杆3</dt><dd>{gear.L} mm</dd></div>
          <div><dt>杆2 / 杆4</dt><dd>{gear.l} mm</dd></div>
          <div><dt>换挡接点 C</dt><dd style={{ color: gear.accent }}>{gear.hole}</dd></div>
          <div><dt>缩放比 k</dt><dd>{gear.k.toFixed(2)}</dd></div>
        </dl>
        {p.shiftPrevId && (
          <div className="shift-banner" role="status">
            <span>
              已换档：接点 <b>C</b> 从 <b>{GEARS[p.shiftPrevId].hole}</b> 换到 <b style={{ color: gear.accent }}>{gear.hole}</b>，
              图中琥珀色箭头标出移位；四根杆已按本档长度重画。
            </span>
            <button type="button" className="mini-btn" onClick={p.onDismissShift}>知道了</button>
          </div>
        )}
      </Card>

      {/* 2. 运笔与姿态 */}
      <Card title="运笔 · 姿态 · 分段" icon="✏️">
        <div className="pen-row">
          <button
            type="button"
            className={`btn btn-pen ${p.penDown ? 'pen-down' : 'pen-up'}`}
            onClick={p.onTogglePen}
            aria-pressed={p.penDown}
          >
            {p.penDown ? '🔴 落笔中（拖动即描线）' : '⚪ 已抬笔（只移动不描线）'}
          </button>
          <button
            type="button"
            className="btn btn-posture"
            onClick={p.onSwitchBranch}
            disabled={p.penDown}
            title={p.penDown ? '请先抬笔，再切换杆姿态' : '在同一临摹笔位切换到另一种杆姿态'}
          >
            🔄 切换杆姿态
          </button>
        </div>
        <p className="hint">
          当前姿态：<b>{p.branch === 1 ? '姿态 ①（杆系在 OT 射线的一侧）' : '姿态 ②（杆系在 OT 射线的另一侧）'}</b>。
          拖动时始终维持起步时的那一侧；落笔状态下不能换姿态，点「抬笔」后再切。
        </p>
        <Toggle checked={p.layers.ghostBranch} onChange={() => p.onToggleLayer('ghostBranch')}
          label="显示同一笔位的另一姿态（灰色虚影）" />
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={p.onUndo} disabled={!p.canUndo}>↩ 撤销末段</button>
          <button type="button" className="btn btn-ghost" onClick={p.onClearCurrent}>🗑 清空当前稿</button>
          <button type="button" className="btn btn-ghost" onClick={p.onClearMarks} disabled={p.boundaryMarkCount === 0}>
            ⌖ 清除越界标记（{p.boundaryMarkCount}）
          </button>
        </div>
        <p className="hint">当前稿：{p.currentStrokeCount} 段连续线 · {p.currentPointCount} 个采样点；每次「落笔→拖动→抬笔」生成独立一段。</p>
      </Card>

      {/* 3. 视图与图层 */}
      <Card title="视图与图层" icon="👁️">
        <div className="segmented">
          {([['table', '台面全景'], ['input', '原笔迹'], ['output', '出图笔迹']] as [ViewMode, string][]).map(([v, label]) => (
            <button key={v} type="button" className={p.view === v ? 'seg-active' : ''} onClick={() => p.onSetView(v)}>
              {label}
            </button>
          ))}
        </div>
        <div className="layer-list">
          {LAYER_LABELS.map((l) => (
            <Toggle key={l.key} checked={p.layers[l.key]} onChange={() => p.onToggleLayer(l.key)} label={l.label} />
          ))}
        </div>
      </Card>

      {/* 4. 旧稿对照 / 第二份 */}
      <Card title="旧稿存档 · 换档描第二份" icon="📚">
        {!p.oldDraft ? (
          <>
            <p className="hint">
              先在当前档位描完一份（可配合底图与采样核对），然后把这份完成稿存档为<b>旧稿</b>；
              再切换到另一档描第二份，紫色旧稿会一直留在台面上作对照。
            </p>
            <button type="button" className="btn btn-primary" onClick={p.onArchive}
              disabled={p.currentStrokeCount === 0}>
              📦 存档当前稿为旧稿
            </button>
            {p.currentStrokeCount === 0 && <p className="hint warn">还没有笔迹，先落笔描一段。</p>}
          </>
        ) : (
          <>
            <div className="draft-card old">
              <div className="draft-head">
                <b>📦 {p.oldDraft.name}</b>
                <span className="tag" style={{ color: GEARS[p.oldDraft.gearId].accent, borderColor: GEARS[p.oldDraft.gearId].accent }}>
                  {GEARS[p.oldDraft.gearId].ratioText} · k={p.oldDraft.k}
                </span>
              </div>
              <p className="hint">{p.oldDraft.strokes.length} 段笔迹 · 已冻结存档，换档不会改变它的坐标。</p>
              <Toggle checked={p.layers.oldDraft} onChange={() => p.onToggleLayer('oldDraft')} label="在台面上叠加显示旧稿" />
              <button type="button" className="btn btn-ghost block" onClick={p.onArchive}>用当前稿替换旧稿</button>
            </div>
            <div className="draft-card current">
              <div className="draft-head"><b>✏️ 当前第二份（新稿）</b><span className="tag" style={{ color: gear.accent, borderColor: gear.accent }}>{gear.ratioText}</span></div>
              <p className="hint">{p.currentStrokeCount} 段 · {p.currentPointCount} 点。切到其它档位后继续描，红稿与紫旧稿可直接比对缩放比例。</p>
            </div>
            <div className="target-row">
              <span>出图视图 / 导出对象：</span>
              <div className="segmented small">
                <button type="button" className={p.outputTarget === 'current' ? 'seg-active' : ''}
                  onClick={() => p.onSelectOutputTarget('current')}>当前新稿</button>
                <button type="button" className={p.outputTarget === 'old' ? 'seg-active' : ''}
                  onClick={() => p.onSelectOutputTarget('old')}>存档旧稿</button>
              </div>
            </div>
          </>
        )}
      </Card>

      {/* 5. 采样核对与测距 */}
      <Card title="采样点核对 · 距离比例" icon="📏">
        <p className="hint">
          点击图上的采样点（或下表「定位」）选两个点，画面会同时标出输入点与对应出图点并画出尺寸线。
          下表按当前档 <b>k={gear.k.toFixed(2)}</b> 计算，至少五组可核对：
        </p>
        <table className="measure-table">
          <thead>
            <tr><th>测量组</th><th>输入 mm</th><th>输出 mm</th><th>比值</th><th></th></tr>
          </thead>
          <tbody>
            {PRESET_PAIRS.map((pr) => {
              const m = measureSamplePair(pr.aId, pr.bId, gear.k);
              const active = p.selectedSampleIds.length === 2 &&
                ((p.selectedSampleIds[0] === pr.aId && p.selectedSampleIds[1] === pr.bId) ||
                 (p.selectedSampleIds[0] === pr.bId && p.selectedSampleIds[1] === pr.aId));
              return (
                <tr key={pr.id} className={active ? 'row-active' : ''}>
                  <td>{pr.label}<em className="pair-ids">{pr.aId}↔{pr.bId}</em></td>
                  <td>{fmt(m.dIn, 1)}</td>
                  <td className="out-num">{fmt(m.dOut, 1)}</td>
                  <td><b>{m.ratio.toFixed(2)}</b></td>
                  <td><button type="button" className="mini-btn" onClick={() => p.onPickSamples([pr.aId, pr.bId])}>定位</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {p.selectedSampleIds.length === 1 && (
          <p className="hint">
            已选 <b>{sampleById(p.selectedSampleIds[0]).label}</b>；对应出图点 =
            ({fmt(sampleById(p.selectedSampleIds[0]).p.x * gear.k)}, {fmt(sampleById(p.selectedSampleIds[0]).p.y * gear.k)}) mm，再点一个采样点组成测距组。
          </p>
        )}
        {selectedPair && (
          <div className="pair-result">
            <div>当前测量：<b>{selectedPair.a.label.split(' · ')[0]}</b> ↔ <b>{selectedPair.b.label.split(' · ')[0]}</b></div>
            <div>输入距离 <b>{fmt(selectedPair.dIn, 2)} mm</b> ｜ 输出距离 <b className="out-num">{fmt(selectedPair.dOut, 2)} mm</b></div>
            <div>距离比例 <b className="ratio-badge">{selectedPair.ratio.toFixed(3)}</b>（应等于档位 k = {gear.k}）</div>
            <button type="button" className="btn btn-primary small-btn" onClick={p.onSaveCurrentPair}>＋ 保存这组测量</button>
          </div>
        )}
        {p.customPairs.length > 0 && (
          <div className="custom-pairs">
            {p.customPairs.map((cp) => {
              const m = measureSamplePair(cp.aId, cp.bId, gear.k);
              return (
                <div key={cp.id} className="custom-pair-row">
                  <button type="button" className="pair-reselect" onClick={() => p.onPickSamples([cp.aId, cp.bId])}>
                    {cp.aId}↔{cp.bId}：{fmt(m.dIn, 1)} → {fmt(m.dOut, 1)} mm，×{m.ratio.toFixed(2)}
                  </button>
                  <button type="button" className="mini-btn danger" onClick={() => p.onRemoveCustomPair(cp.id)}>删</button>
                </div>
              );
            })}
          </div>
        )}
        <p className="hint">采样点共 {SAMPLES.length} 个（含折角顶点与各段中点/端点），悬停可见坐标与对应出图坐标。</p>
      </Card>

      {/* 6. 导出 */}
      <Card title="导出可独立打开的 SVG" icon="💾">
        <div className="target-row">
          <span>导出对象</span>
          <div className="segmented small">
            <button type="button" className={p.outputTarget === 'current' ? 'seg-active' : ''}
              onClick={() => p.onSelectOutputTarget('current')}>当前新稿</button>
            <button type="button" className={p.outputTarget === 'old' ? 'seg-active' : ''}
              onClick={() => p.onSelectOutputTarget('old')} disabled={!p.oldDraft}>存档旧稿</button>
          </div>
        </div>
        <button type="button" className="btn btn-export block" onClick={p.onExport}>
          ⬇ 导出正在查看的出图笔迹（.svg）
        </button>
        {p.exportInfo && (
          <p className="hint ok">
            已生成：{p.exportInfo.segments} 个线段路径（与画面每段一一对应），
            画布 {fmt(p.exportInfo.widthMm, 1)} × {fmt(p.exportInfo.heightMm, 1)} mm；
            文件宽高以毫米声明、内含 50 mm 比例尺，用浏览器/Inkscape/Illustrator 打开即可量实际大小。
          </p>
        )}
      </Card>

      {/* 7. 日志 */}
      <Card title="操作记录" icon="🧾">
        <ul className="log-list">
          {p.logs.map((l) => (
            <li key={l.id} className={`log-${l.tone}`}><span className="log-time">{l.time}</span>{l.text}</li>
          ))}
        </ul>
      </Card>
    </aside>
  );
}
