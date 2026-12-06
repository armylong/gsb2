interface MobileDockProps {
  total: number;
  activeIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onOpenList: () => void;
  onReturnToText: () => void;
}

/**
 * 窄屏底部停靠条：命中列表收起后，当前项仍通过计数 + 原文高亮保持可见，
 * 并提供上一处 / 下一处 / 打开列表 / 回到原文。
 */
export function MobileDock({
  total,
  activeIndex,
  onPrev,
  onNext,
  onOpenList,
  onReturnToText,
}: MobileDockProps) {
  if (total === 0) return null;
  const current = activeIndex >= 0 ? activeIndex + 1 : 1;
  return (
    <div className="mobile-dock" role="toolbar" aria-label="命中位置导航">
      <button type="button" className="dock-btn" onClick={onPrev} aria-label="上一处命中">
        <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
          <path d="M10 3.5 5.5 8 10 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button type="button" className="dock-counter" onClick={onOpenList} aria-label="展开命中列表">
        <span className="dock-count">
          {current}
          <span className="dock-total"> / {total}</span>
        </span>
        <span className="dock-list-label">命中列表</span>
      </button>
      <button type="button" className="dock-btn" onClick={onNext} aria-label="下一处命中">
        <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
          <path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button type="button" className="dock-btn dock-text-btn" onClick={onReturnToText} aria-label="回到原文高亮">
        原文
      </button>
    </div>
  );
}
