import { useRef } from 'react';
import { PRESETS, Preset } from '../model/presets.ts';
import type { KeyEvent, MatrixConfig } from '../model/types.ts';
import { exportConfig, importConfig } from '../model/serialize.ts';

interface Props {
  config: MatrixConfig;
  events: KeyEvent[];
  activePresetId: string | null;
  onLoad: (preset: Preset) => void;
  onImport: (config: MatrixConfig, events: KeyEvent[], errors: string[]) => void;
  onUndo: () => void;
  onClear: () => void;
}

/** 内置摆法、事件序列编辑与接线/步骤的导入导出 */
export function PresetPanel({ config, events, activePresetId, onLoad, onImport, onUndo, onClear }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);

  const handleExport = () => {
    const blob = new Blob([exportConfig(config, events)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'keyboard-matrix.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFile = async (file: File) => {
    const text = await file.text();
    const result = importConfig(text);
    if (result.config && result.events) {
      onImport(result.config, result.events, result.errors);
    } else {
      onImport(config, events, result.errors);
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <div className="panel">
      <div className="panel-title">
        示例摆法与数据
        <span className="hint">内置一组正常多键 + 两组易误判摆法</span>
      </div>

      <div className="preset-list">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`preset ${activePresetId === p.id ? 'preset-on' : ''}`}
            onClick={() => onLoad(p)}
          >
            <strong>{p.name}</strong>
            <em>{p.description}</em>
          </button>
        ))}
      </div>

      <div className="io-row">
        <button type="button" className="btn" onClick={onUndo} disabled={events.length === 0}>↩ 撤销最后一次按/松</button>
        <button type="button" className="btn" onClick={onClear} disabled={events.length === 0}>清空序列</button>
      </div>
      <div className="io-row">
        <button type="button" className="btn btn-primary" onClick={handleExport}>⤓ 导出接线与步骤 JSON</button>
        <button type="button" className="btn" onClick={() => fileRef.current?.click()}>⤒ 导入 JSON</button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
          }}
        />
      </div>
    </div>
  );
}
