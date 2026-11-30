import type { PreviewKind, PreviewSettings } from '../types';

interface Props {
  settings: PreviewSettings;
  onChange: (next: PreviewSettings) => void;
  onExportHtml: () => void;
  onExportJson: () => void;
  onResetSample: () => void;
}

const SIZE_LABEL: Record<PreviewKind, string> = {
  landscape: '横屏',
  portrait: '竖屏',
  phone: '手机',
};

export function SettingsBar({
  settings,
  onChange,
  onExportHtml,
  onExportJson,
  onResetSample,
}: Props) {
  const setSize = (kind: PreviewKind, field: 'width' | 'height', v: number) => {
    if (!Number.isFinite(v) || v < 40) return;
    onChange({
      ...settings,
      sizes: {
        ...settings.sizes,
        [kind]: { ...settings.sizes[kind], [field]: Math.round(v) },
      },
    });
  };

  const setTypo = (field: 'fontSize' | 'lineHeight' | 'headingSize', v: number) => {
    if (!Number.isFinite(v) || v <= 0) return;
    onChange({ ...settings, [field]: v });
  };

  return (
    <section className="settings-bar" aria-label="预览与排版设置">
      <div className="settings-group">
        <span className="field-label">各预览独立宽高（px，牌面高度即内容预算）</span>
        <div className="size-grid">
          {(Object.keys(settings.sizes) as PreviewKind[]).map((kind) => (
            <div key={kind} className="size-row" data-testid={`size-row-${kind}`}>
              <span>{SIZE_LABEL[kind]}</span>
              <label>
                宽
                <input
                  type="number"
                  min={40}
                  value={settings.sizes[kind].width}
                  aria-label={`${SIZE_LABEL[kind]}宽度`}
                  onChange={(e) => setSize(kind, 'width', Number(e.target.value))}
                />
              </label>
              <label>
                高
                <input
                  type="number"
                  min={40}
                  value={settings.sizes[kind].height}
                  aria-label={`${SIZE_LABEL[kind]}高度`}
                  onChange={(e) => setSize(kind, 'height', Number(e.target.value))}
                />
              </label>
            </div>
          ))}
        </div>
      </div>

      <div className="settings-group">
        <span className="field-label">共用排版参数（三个预览同时生效）</span>
        <div className="typo-row">
          <label>
            正文字号
            <input
              type="number"
              min={8}
              step={1}
              value={settings.fontSize}
              onChange={(e) => setTypo('fontSize', Number(e.target.value))}
            />
          </label>
          <label>
            标题字号
            <input
              type="number"
              min={8}
              step={1}
              value={settings.headingSize}
              onChange={(e) => setTypo('headingSize', Number(e.target.value))}
            />
          </label>
          <label>
            行高
            <input
              type="number"
              min={1}
              step={0.05}
              value={settings.lineHeight}
              onChange={(e) => setTypo('lineHeight', Number(e.target.value))}
            />
          </label>
        </div>
      </div>

      <div className="settings-group actions">
        <button type="button" onClick={onExportHtml}>
          导出预览 HTML（带当前尺寸）
        </button>
        <button type="button" onClick={onExportJson}>
          导出草稿 JSON
        </button>
        <button type="button" onClick={onResetSample}>
          重置为内置小样
        </button>
      </div>
    </section>
  );
}
