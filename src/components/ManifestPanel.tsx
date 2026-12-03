import { useMemo, useState } from 'react';
import { buildManifest, getIconDef } from '../icons';
import type { ColorOverrides, SetId, Theme } from '../icons';

interface ManifestPanelProps {
  setId: SetId;
  iconName: string;
  theme: Theme;
  overrides: ColorOverrides;
  removedPartIds: ReadonlySet<string>;
}

const sourceLabel: Record<string, string> = {
  override: '实例覆盖',
  role: '套装默认色',
  gradient: '渐变',
  cutout: '镂空',
};

/** 可展开的依赖清单：这一枚实际依赖了哪些图形与颜色，对不上或缺一块直接标红 */
export function ManifestPanel({ setId, iconName, theme, overrides, removedPartIds }: ManifestPanelProps) {
  const [open, setOpen] = useState(false);
  const def = getIconDef(setId, iconName);
  const manifest = useMemo(
    () => (def ? buildManifest(def, theme, overrides, removedPartIds) : null),
    [def, theme, overrides, removedPartIds],
  );

  if (!def || !manifest) return null;
  const panelId = `manifest-${setId}-${iconName}`;

  return (
    <div className="manifest">
      <button
        type="button"
        className="manifest-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? '▾ 收起依赖清单' : '▸ 展开依赖清单'}
        {manifest.missingPartIds.length > 0 && (
          <span className="badge badge-broken">缺料 {manifest.missingPartIds.length}</span>
        )}
      </button>

      {open && (
        <div id={panelId} className="manifest-body">
          <section>
            <h4>图形部件依赖（{manifest.partDependencies.length}）</h4>
            <ul className="dep-list">
              {manifest.partDependencies.map((dep) => (
                <li key={dep.layerId} className={dep.found ? '' : 'dep-broken'}>
                  <code>{dep.partId}</code>
                  <span className="dep-layer">layer “{dep.layerId}” · {dep.note}</span>
                  <span className={`dep-state ${dep.found ? 'ok' : 'broken'}`}>
                    {dep.found ? '✓ 引用有效' : '✗ 引用失效/缺料'}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h4>颜色依赖（{manifest.colorDependencies.length}）</h4>
            <ul className="dep-list">
              {manifest.colorDependencies.map((dep) => (
                <li key={dep.layerId}>
                  <code>{dep.layerId}</code>
                  <span className="dep-source">{sourceLabel[dep.source] ?? dep.source}</span>
                  <span className="dep-detail">{dep.sourceDetail}</span>
                  {dep.effectiveColor && !dep.effectiveColor.startsWith('url(') && (
                    <span className="swatch" style={{ background: dep.effectiveColor }} aria-hidden />
                  )}
                  {dep.effectiveColor?.startsWith('url(') && <span className="swatch swatch-gradient" aria-hidden />}
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h4>渐变与镂空</h4>
            <p className="manifest-line">
              渐变：{manifest.gradients.length === 0 ? '无' : manifest.gradients.map((g) => `${g.id}(${g.fromRole}→${g.toRole}, ${g.angle}°)`).join('；')}
            </p>
            <p className="manifest-line">
              镂空 layer：{manifest.cutouts.length === 0 ? '无' : manifest.cutouts.join('、')}
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
