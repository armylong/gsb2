import type { UnsupportedMark } from '../braille/types';

interface UnsupportedPanelProps {
  marks: UnsupportedMark[];
  onLocate: (mark: UnsupportedMark) => void;
}

/** 暂不支持字符清单：逐项给出码位、分类与原因，点击可在原文中定位 */
export function UnsupportedPanel({ marks, onLocate }: UnsupportedPanelProps) {
  if (marks.length === 0) {
    return (
      <div className="unsup-panel unsup-panel--ok">
        <h3>字符覆盖检查</h3>
        <p className="unsup-ok-text">✓ 当前原文中的所有字符都在支持范围内（字母、数字、空格与常用标点）。</p>
      </div>
    );
  }

  return (
    <div className="unsup-panel">
      <h3>
        暂不支持的字符（{marks.length}）
        <span className="unsup-title-note">已原位保留为占位格，后续对应关系准确</span>
      </h3>
      <ul className="unsup-list">
        {marks.map((m) => (
          <li key={`${m.offset}-${m.codePoint}`}>
            <button type="button" className="unsup-item" onClick={() => onLocate(m)} title={m.reason}>
              <span className="unsup-char" aria-hidden="true">
                {m.char}
              </span>
              <span className="unsup-main">
                <span className="unsup-meta">
                  U+{m.codePoint.toString(16).toUpperCase().padStart(4, '0')} · {m.category} · 偏移 {m.offset}
                </span>
                <span className="unsup-reason">{m.reason}</span>
              </span>
              <span className="unsup-locate">定位</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
