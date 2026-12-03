import { useMemo, useState } from 'react';
import { buildStandaloneSvg, downloadSvg, getIconDef } from '../icons';
import type { IconInstance, Theme } from '../icons';

interface ExportPanelProps {
  instances: IconInstance[];
  removedPartIds: ReadonlySet<string>;
  onExported: (svgText: string, selected: IconInstance[]) => void;
}

/** 混排选择 -> 自包含 SVG 样稿导出 */
export function ExportPanel({ instances, removedPartIds, onExported }: ExportPanelProps) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(instances.map((i) => i.uid)));
  const [theme, setTheme] = useState<Theme>('light');
  const [withLabels, setWithLabels] = useState(true);
  const [perRow, setPerRow] = useState(6);

  // 实例列表变化后（增删）同步选择集，保留仍存在的 uid
  const validSelected = useMemo(
    () => new Set(instances.filter((i) => selected.has(i.uid)).map((i) => i.uid)),
    [instances, selected],
  );

  const toggle = (uid: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const chosen = instances.filter((i) => validSelected.has(i.uid));

  const doExport = () => {
    if (chosen.length === 0) return;
    const svg = buildStandaloneSvg(
      chosen.map((i) => ({
        uid: i.uid,
        setId: i.setId,
        iconName: i.iconName,
        size: i.size,
        overrides: i.overrides,
      })),
      { theme, removedPartIds, withLabels, perRow },
    );
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadSvg(svg, `icon-proof-${stamp}.svg`);
    onExported(svg, chosen);
  };

  return (
    <section className="export-panel" aria-labelledby="export-heading">
      <h3 id="export-heading">导出独立 SVG 样稿</h3>
      <p className="panel-desc">
        勾选要混排的图标；导出文件内联全部 path、颜色、渐变与镂空 mask，并带结构化清单，
        用浏览器直接打开即可查看，不依赖本网页和任何样式表。
      </p>

      <div className="export-options">
        <label className="mini-control">
          样稿底色
          <select value={theme} onChange={(e) => setTheme(e.target.value as Theme)} aria-label="导出样稿主题">
            <option value="light">浅色底（记录浅色区有效色）</option>
            <option value="dark">深色底（记录深色区有效色）</option>
          </select>
        </label>
        <label className="mini-control">
          每行枚数
          <input
            type="number" min={1} max={12} value={perRow}
            aria-label="每行图标枚数"
            onChange={(e) => setPerRow(Math.max(1, Math.min(12, Number(e.target.value) || 6)))}
          />
        </label>
        <label className="switch-line compact">
          <input type="checkbox" checked={withLabels} onChange={(e) => setWithLabels(e.target.checked)} />
          <span>标注套装/名称</span>
        </label>
      </div>

      <ul className="export-pick-list">
        {instances.map((inst) => {
          const def = getIconDef(inst.setId, inst.iconName);
          return (
            <li key={inst.uid}>
              <label className="pick-line">
                <input
                  type="checkbox"
                  checked={validSelected.has(inst.uid)}
                  onChange={() => toggle(inst.uid)}
                  aria-label={`选择 ${inst.setId}/${inst.iconName} 实例 ${inst.uid.slice(-4)}`}
                />
                <span className="pick-meta">
                  <code>{inst.setId}/{inst.iconName}</code>
                  <em>{def?.label} · {inst.size}px · #{inst.uid.slice(-4)}</em>
                  {Object.keys(inst.overrides).length > 0 && (
                    <span className="badge badge-override">覆盖 {Object.keys(inst.overrides).length} 色</span>
                  )}
                </span>
              </label>
            </li>
          );
        })}
        {instances.length === 0 && <li className="empty-hint">校样台上还没有实例。</li>}
      </ul>

      <div className="export-actions">
        <button type="button" className="btn btn-primary" disabled={chosen.length === 0} onClick={doExport}>
          导出 {chosen.length} 枚为独立 SVG
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => setSelected(new Set(instances.map((i) => i.uid)))}
        >
          全选
        </button>
        <button type="button" className="link-btn" onClick={() => setSelected(new Set())}>
          全不选
        </button>
      </div>
    </section>
  );
}
