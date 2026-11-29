import { useRef, useState } from 'react';
import { useStore, validateImport, normalizeImport } from '../store';
import { validateAllRoutes } from '../lib/validate';
import type { AppState } from '../types';
import { Badge } from './Badge';
import { Modal } from './Modal';

export function ImportModal({ onClose }: { onClose: () => void }) {
  const { dispatch } = useStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<AppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');

  const readFile = (file: File) => {
    setError(null);
    setParsed(null);
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const raw = JSON.parse(String(reader.result));
        const invalid = validateImport(raw);
        if (invalid) {
          setError(invalid);
          return;
        }
        setParsed(normalizeImport(raw as AppState));
      } catch {
        setError('文件不是合法 JSON');
      }
    };
    reader.onerror = () => setError('读取文件失败');
    reader.readAsText(file);
  };

  const previewIssues = parsed ? validateAllRoutes(parsed.routes, parsed.stops) : [];
  const overrideCount = parsed
    ? parsed.routes.reduce((n, r) => n + r.overrides.length, 0)
    : 0;

  return (
    <Modal title="导入草稿并预览" onClose={onClose} wide>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) readFile(f);
        }}
      />
      <div className="form-actions">
        <button className="btn" onClick={() => fileRef.current?.click()}>
          选择 JSON 草稿文件
        </button>
        {fileName && <span className="muted">已选择：{fileName}</span>}
      </div>

      {error && (
        <div className="issue-box">
          <Badge tone="danger">导入失败</Badge>
          <span>{error}</span>
        </div>
      )}

      {parsed && (
        <div className="stack">
          <div className="card">
            <h4>导入预览</h4>
            <ul className="impact-list">
              <li>停靠点 {parsed.stops.length} 个；线路 {parsed.routes.length} 条。</li>
              <li>线路独有覆盖 {overrideCount} 处；修改记录 {parsed.history?.length ?? 0} 条。</li>
              <li>
                儿童版回退策略：
                {parsed.settings.childFallback === 'normal' ? '回退普通版' : '显式标记缺失'}
              </li>
            </ul>
          </div>

          {previewIssues.length > 0 ? (
            <div className="issue-box">
              <h4>顺序检查未通过（{previewIssues.length} 项），导入后请尽快修复</h4>
              <ul>
                {previewIssues.map((iss, i) => (
                  <li key={i} className="issue-line">
                    <Badge tone={iss.type === 'dangling' ? 'danger' : 'missing'}>
                      {iss.type === 'dangling' ? '断链' : '重复'}
                    </Badge>
                    {iss.routeName}：{iss.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p>
              <Badge tone="public">顺序检查通过</Badge>
              所有线路编号均能对应到停靠点。
            </p>
          )}

          <div className="form-actions">
            <button
              className="btn btn--primary"
              onClick={() => {
                dispatch({ type: 'replaceAll', state: parsed });
                onClose();
              }}
            >
              确认导入并替换当前草稿
            </button>
            <button className="btn btn--ghost" onClick={onClose}>
              取消
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
