import type { AnnEdit, AnchorsState, ClockDef, LayoutResult } from '../types';
import { gidOf } from '../types';

interface InspectorProps {
  clock: ClockDef;
  edits: Record<string, AnnEdit>;
  anchors: AnchorsState;
  layout: LayoutResult;
  sizeKey: string;
  manualForSize: Record<string, number>;
  selectedGid: string | null;
  canUndo: boolean;
  onSelect: (gid: string) => void;
  onEdit: (gid: string, patch: Partial<AnnEdit>) => void;
  onTogglePin: (gid: string) => void;
  onResetAnchor: (gid: string) => void;
  onUndo: () => void;
}

export default function Inspector(props: InspectorProps) {
  const {
    clock, edits, anchors, layout, sizeKey, manualForSize, selectedGid,
    canUndo, onSelect, onEdit, onTogglePin, onResetAnchor, onUndo,
  } = props;

  const selectedSeed = clock.annotations.find((a) => gidOf(clock.id, a.id) === selectedGid) ?? null;
  const selectedGidReal = selectedSeed ? gidOf(clock.id, selectedSeed.id) : null;
  const selectedEdit = selectedGidReal ? edits[selectedGidReal] : null;
  const selectedCard = selectedGidReal ? layout.cards[selectedGidReal] : null;
  const selectedPart = selectedSeed ? clock.parts.find((p) => p.id === selectedSeed.partId) : null;
  const anchorOverridden = !!selectedSeed && !!anchors[clock.id]?.[selectedSeed.id];
  const pinnedCount = Object.keys(manualForSize).length;

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <div>
          <h2>{clock.name}</h2>
          <p>{clock.tagline}</p>
        </div>
      </div>

      {layout.warnings.length > 0 && (
        <section className="panel warn-panel">
          <h3 className="panel-title warn-title">⚠ 排版冲突（{layout.warnings.length}）</h3>
          {layout.warnings.map((w, i) => (
            <div key={i} className="warn-item">
              <p className="warn-text">{w.text}</p>
              <div className="warn-chips">
                {w.ids.map((gid) => {
                  const c = layout.cards[gid];
                  if (!c) return null;
                  const seed = clock.annotations.find((a) => gidOf(clock.id, a.id) === gid);
                  return (
                    <button key={gid} className="warn-chip" onClick={() => onSelect(gid)}>
                      #{c.number} {edits[gid]?.title ?? seed?.title ?? gid}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <p className="warn-hint">图中红色虚线、红色编号与边框即为涉及的注释；拖动卡片或锚点可化解。</p>
        </section>
      )}

      <section className="panel">
        <h3 className="panel-title">
          注释列表
          <span className="panel-meta">已固定 {pinnedCount} 条 · 当前画幅 {sizeKey}</span>
        </h3>
        <div className="ann-list">
          {clock.annotations.map((seed, i) => {
            const gid = gidOf(clock.id, seed.id);
            const c = layout.cards[gid];
            const edit = edits[gid];
            const active = gid === selectedGidReal;
            const warn = layout.warningIds.has(gid);
            return (
              <button
                key={seed.id}
                className={`ann-item${active ? ' active' : ''}${warn ? ' warn' : ''}`}
                onClick={() => onSelect(gid)}
              >
                <span className={`num-badge${warn ? ' danger' : ''}`}>{i + 1}</span>
                <span className="ann-item-text">
                  <span className="ann-item-title">{edit?.title || seed.title}</span>
                  <span className="ann-item-sub">
                    {edit?.side === 'left' ? '左侧' : '右侧'}
                    {c?.fixed ? ' · 已固定' : ''}
                    {warn ? ' · 冲突' : ''}
                  </span>
                </span>
                {c?.fixed && <span className="pin-dot" title="该位置已手动固定">📌</span>}
              </button>
            );
          })}
        </div>
      </section>

      {selectedSeed && selectedEdit && selectedCard && (
        <section className="panel editor-panel">
          <h3 className="panel-title">
            编辑注释 #{selectedCard.number}
            <span className="panel-meta">零件：{selectedPart?.name ?? selectedSeed.partId}</span>
          </h3>

          <div className="field">
            <label htmlFor="ann-title">标注标题</label>
            <input
              id="ann-title"
              type="text"
              value={selectedEdit.title}
              maxLength={40}
              onChange={(e) => onEdit(selectedGidReal!, { title: e.target.value })}
              placeholder="输入零件名称"
            />
          </div>

          <div className="field">
            <label htmlFor="ann-body">
              说明文字 <span className="char-count">{selectedEdit.body.length} 字</span>
            </label>
            <textarea
              id="ann-body"
              rows={5}
              value={selectedEdit.body}
              maxLength={220}
              onChange={(e) => onEdit(selectedGidReal!, { body: e.target.value })}
              placeholder="输入这段说明；字数变化后该侧会自动重新排版"
            />
          </div>

          <div className="field">
            <label>注释排在</label>
            <div className="seg seg-block">
              <button
                className={selectedEdit.side === 'left' ? 'active' : ''}
                onClick={() => onEdit(selectedGidReal!, { side: 'left' })}
              >
                左边
              </button>
              <button
                className={selectedEdit.side === 'right' ? 'active' : ''}
                onClick={() => onEdit(selectedGidReal!, { side: 'right' })}
              >
                右边
              </button>
            </div>
          </div>

          <div className="editor-actions">
            <button
              className={`btn ${selectedCard.fixed ? 'btn-pinned' : 'btn-soft'}`}
              onClick={() => onTogglePin(selectedGidReal!)}
              title="把这条注释的当前位置固定；自动排版会绕开它"
            >
              {selectedCard.fixed ? '📌 取消固定' : '📌 固定当前位置'}
            </button>
            <button
              className="btn btn-soft"
              onClick={() => onResetAnchor(selectedGidReal!)}
              disabled={!anchorOverridden}
              title="把编号锚点放回零件默认位置"
            >
              重置锚点
            </button>
          </div>

          <button className="btn btn-ghost undo-inline" onClick={onUndo} disabled={!canUndo}>
            ↶ 撤销上一笔拖动（保留文字修改）
          </button>
        </section>
      )}

      <section className="panel help-panel">
        <h3 className="panel-title">操作要点</h3>
        <ul>
          <li>拖动图上的<b>编号圆点</b>，可把引线锚点移到零件的任意位置；放大后锚点仍跟随零件坐标系。</li>
          <li>拖动<b>注释卡片</b>即把该条固定在新位置，并按当前画幅尺寸记住；切换大/中/小画幅后各自恢复。</li>
          <li>固定至少两条后，修改其他注释字数或切换画幅，自动排版会保留固定项并绕开。</li>
          <li>空间不足或引线交叉时，图上红色标注与上方冲突清单会列出涉及的注释编号。</li>
          <li>选中注释会高亮对应引线与零件；<b>⌘/Ctrl + Z</b> 只撤销拖动这一笔，不影响文字。</li>
          <li>“导出 SVG”生成当前画幅尺寸的独立文件，浏览器直接打开即可看到全部注释与引线。</li>
        </ul>
      </section>
    </aside>
  );
}
