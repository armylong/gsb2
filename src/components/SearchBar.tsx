import type { RefObject } from 'react';
import { SEARCH_CHIPS } from '../data/manual';

interface SearchBarProps {
  query: string;
  resultCount: number;
  hasQuery: boolean;
  inputRef: RefObject<HTMLInputElement>;
  onChange: (value: string) => void;
  onClear: () => void;
  onArrowDown: () => void;
  onArrowUp: () => void;
  onEnter: () => void;
}

export function SearchBar({
  query,
  resultCount,
  hasQuery,
  inputRef,
  onChange,
  onClear,
  onArrowDown,
  onArrowUp,
  onEnter,
}: SearchBarProps) {
  return (
    <div className="search-zone">
      <div className="search-box" role="search">
        <span className="search-icon" aria-hidden="true">
          <svg viewBox="0 0 20 20" width="18" height="18">
            <circle cx="9" cy="9" r="6" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="m13.5 13.5 4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </span>
        <input
          ref={inputRef}
          type="search"
          value={query}
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          aria-label="搜索借用说明正文"
          placeholder="搜索词、编号或英文，例如：测量 / Ａ-Ｍ０７ / caliper"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              onArrowDown();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              onArrowUp();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              onEnter();
            } else if (e.key === 'Escape') {
              e.currentTarget.blur();
            }
          }}
        />
        {hasQuery && (
          <button
            type="button"
            className="search-clear"
            aria-label="清除检索词（折页开合状态保留）"
            title="清除检索词"
            onClick={onClear}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M3 3l10 10M13 3 3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        )}
        <span className={`search-count${hasQuery ? ' is-visible' : ''}`} aria-live="polite">
          {hasQuery ? `${resultCount} 处` : ''}
        </span>
      </div>

      <div className="search-chips" aria-label="内置测试词例">
        {SEARCH_CHIPS.map((chip) => (
          <button
            key={chip.query}
            type="button"
            className="chip"
            title={chip.hint}
            onClick={() => onChange(chip.query)}
          >
            {chip.label}
          </button>
        ))}
      </div>
      <p className="keyboard-hints">
        <kbd>/</kbd> 聚焦搜索 · <kbd>↑</kbd><kbd>↓</kbd> 循环选择结果并跳到原文 ·{' '}
        <kbd>Enter</kbd> 聚焦原文高亮 · <kbd>Esc</kbd> 离开输入
      </p>
    </div>
  );
}
