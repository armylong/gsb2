import { useEffect, useRef } from 'react';
import type { Hit } from '../lib/search';
import { HighlightedRange } from './Highlight';

interface ResultPanelProps {
  hits: Hit[];
  activeIndex: number;
  query: string;
  copiedHitId: string | null;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelect: (index: number, opts?: { focusMark?: boolean }) => void;
  onMove: (delta: number, origin: 'input' | 'list', fromIndex?: number) => void;
  onReturnToText: () => void;
  onPrev: () => void;
  onNext: () => void;
  onCopyHit: (hit: Hit) => void;
}

function CopyIcon({ copied }: { copied: boolean }) {
  if (copied) {
    return (
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
        <path
          d="m3 8.5 3 3 7-7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path
        d="M6.5 2.5h6a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path
        d="M9.5 5.5h-6a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1Z"
        fill="var(--surface)"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function ResultPanel({
  hits,
  activeIndex,
  query,
  copiedHitId,
  mobileOpen,
  onCloseMobile,
  onSelect,
  onMove,
  onReturnToText,
  onPrev,
  onNext,
  onCopyHit,
}: ResultPanelProps) {
  const listRef = useRef<HTMLOListElement>(null);

  // 键盘在搜索框里移动选择时，把对应行滚动到列表视口内（只动列表自身滚动条）。
  useEffect(() => {
    const list = listRef.current;
    if (!list || activeIndex < 0) return;
    const row = document.getElementById(`result-row-${activeIndex}`);
    if (!row) return;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const pad = 6;
    if (rowRect.top < listRect.top + pad) {
      list.scrollTop -= listRect.top + pad - rowRect.top;
    } else if (rowRect.bottom > listRect.bottom - pad) {
      list.scrollTop += rowRect.bottom - (listRect.bottom - pad);
    }
  }, [activeIndex, hits.length, mobileOpen]);

  const activeHit = activeIndex >= 0 ? hits[activeIndex] : null;

  return (
    <aside
      className={`result-panel${mobileOpen ? ' is-mobile-open' : ''}`}
      aria-label="搜索结果列表"
      data-mobile-open={mobileOpen}
    >
      <div className="result-panel-head">
        <div className="result-panel-title">
          <h2>命中位置</h2>
          <span className="result-total" aria-live="polite">
            {query.trim() ? `${hits.length} 处` : '输入关键词开始检索'}
          </span>
        </div>
        <div className="result-panel-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onPrev}
            disabled={hits.length === 0}
            title="上一处（↑）"
            aria-label="上一处命中"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M10 3.5 5.5 8 10 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onNext}
            disabled={hits.length === 0}
            title="下一处（↓）"
            aria-label="下一处命中"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className="text-btn return-text-btn"
            onClick={onReturnToText}
            disabled={!activeHit}
            title="把键盘焦点移到原文高亮处（Enter）"
          >
            回到原文
          </button>
          <button
            type="button"
            className="icon-btn mobile-close-btn"
            onClick={onCloseMobile}
            aria-label="收起命中列表"
            title="收起列表"
          >
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <path d="M3 3l10 10M13 3 3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {hits.length === 0 ? (
        <div className="result-empty">
          {query.trim() ? (
            <>
              <p>没有找到与「{query}」匹配的出现位置。</p>
              <p className="result-empty-hint">
                试试更短的词，或使用下方词例；匹配会忽略空格、全半角与英文大小写。
              </p>
            </>
          ) : (
            <p className="result-empty-hint">
              搜索会穿透三层折页，直达每一段正文；每条结果都标注所属卷 / 节 / 条与附近原句。
            </p>
          )}
        </div>
      ) : (
        <ol ref={listRef} className="result-list">
          {hits.map((hit, i) => {
            const active = i === activeIndex;
            const copied = copiedHitId === hit.id;
            return (
              <li key={hit.id} className="result-item">
                <div className={`result-card${active ? ' is-active' : ''}`}>
                  <button
                    type="button"
                    id={`result-row-${i}`}
                    className="result-main"
                    aria-current={active ? 'true' : undefined}
                    tabIndex={active || (activeIndex < 0 && i === 0) ? 0 : -1}
                    onClick={() => onSelect(i)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        onMove(1, 'list', i);
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        onMove(-1, 'list', i);
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        onSelect(i, { focusMark: true });
                      }
                    }}
                  >
                    <span className="result-path">
                      <span className="result-code" title="模拟章节标记">
                        {hit.codeText}
                      </span>
                      <span className="result-breadcrumb">{hit.pathText}</span>
                    </span>
                    <span className="result-snippet">
                      <HighlightedRange
                        text={hit.snippet}
                        start={hit.snippetStart}
                        end={hit.snippetEnd}
                        active={active}
                      />
                    </span>
                    <span className="result-foot">
                      <span className="result-index">
                        第 {i + 1} / {hits.length} 处
                      </span>
                      <span className="result-matched">原文命中：{hit.matchedText}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`copy-link-btn${copied ? ' is-copied' : ''}`}
                    onClick={() => void onCopyHit(hit)}
                    aria-label={`复制第 ${i + 1} 处命中的章节标记链接`}
                    title={copied ? '链接已复制' : '复制含章节标记的定位链接'}
                  >
                    <CopyIcon copied={copied} />
                    <span>{copied ? '已复制' : '复制链接'}</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </aside>
  );
}
