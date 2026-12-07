import { useMemo, useState } from 'react';

export interface ExportPayload {
  scope: 'visible' | 'all';
  exportedAt: string;
  count: number;
  hiddenCount: number;
  cards: { id: number; category: string; title: string }[];
}

interface ExportModalProps {
  payload: ExportPayload;
  onClose: () => void;
}

export function ExportModal({ payload, onClose }: ExportModalProps) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => JSON.stringify(payload, null, 2), [payload]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const download = () => {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gallery-selection-${payload.scope}-${payload.count}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="导出预览" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal__head">
          <h2>
            导出预览 · {payload.scope === 'visible' ? '仅可见已选' : '全部已选'}（{payload.count} 张）
          </h2>
          <button type="button" className="btn--ghost" onClick={onClose}>
            关闭
          </button>
        </header>
        {payload.hiddenCount > 0 && (
          <p className="modal__note">
            本次范围之外另有 {payload.hiddenCount} 张已选卡片处于隐藏状态，未包含在该导出中。
          </p>
        )}
        <textarea className="modal__text" readOnly value={text} aria-label="导出 JSON 预览" />
        <footer className="modal__foot">
          <button type="button" className="btn--primary" onClick={download}>
            下载 JSON
          </button>
          <button type="button" onClick={copy}>
            {copied ? '已复制 ✓' : '复制到剪贴板'}
          </button>
        </footer>
      </div>
    </div>
  );
}
