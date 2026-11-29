import { useMemo, useState } from 'react';
import type { Routine, Timeline } from '../types';
import { buildExportText } from '../model/export';

export function ExportPanel({ routine, timeline }: { routine: Routine; timeline: Timeline }) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => buildExportText(routine, timeline), [routine, timeline]);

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
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `队形核对导出_${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="panel-card">
        <h3>排练用导出</h3>
        <div className="small muted" style={{ marginBottom: 8 }}>
          每人的拍数、进出场、走位简图;每个位置标明来自公用段还是本遍单独改动/互换。
        </div>
        <div className="row">
          <button className="primary" onClick={copy}>{copied ? '已复制 ✓' : '复制全文'}</button>
          <button onClick={download}>下载 .txt</button>
        </div>
      </div>
      <textarea className="export-area" readOnly value={text} onFocus={(e) => e.target.select()} />
    </div>
  );
}
