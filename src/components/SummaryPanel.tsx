interface SummaryPanelProps {
  totalSelected: number;
  visibleSelected: number;
  hiddenSelected: number;
  onExportVisible: () => void;
  onExportAll: () => void;
  onSelectAllVisible: () => void;
  onClear: () => void;
  onResetDemo: () => void;
}

export function SummaryPanel({
  totalSelected,
  visibleSelected,
  hiddenSelected,
  onExportVisible,
  onExportAll,
  onSelectAllVisible,
  onClear,
  onResetDemo,
}: SummaryPanelProps) {
  return (
    <aside className="summary" aria-label="选择摘要">
      <h2 className="summary__title">选择摘要</h2>
      <dl className="summary__stats">
        <div>
          <dt>已选总数</dt>
          <dd>{totalSelected}</dd>
        </div>
        <div>
          <dt>其中当前可见</dt>
          <dd>{visibleSelected}</dd>
        </div>
        <div className={hiddenSelected > 0 ? 'summary__warn' : ''}>
          <dt>当前隐藏（仍保留）</dt>
          <dd>{hiddenSelected}</dd>
        </div>
      </dl>
      {hiddenSelected > 0 && (
        <p className="summary__hint" role="status">
          有 {hiddenSelected} 张已选卡片被筛选/排序隐藏，身份仍保留；恢复条件后会重新出现并保持选中。
        </p>
      )}
      <div className="summary__actions">
        <button type="button" onClick={onSelectAllVisible} disabled={false}>
          全选当前可见
        </button>
        <button type="button" className="btn--ghost" onClick={onClear} disabled={totalSelected === 0}>
          清空选择
        </button>
      </div>
      <h3 className="summary__subtitle">预览 / 导出</h3>
      <div className="summary__actions">
        <button type="button" className="btn--primary" onClick={onExportVisible} disabled={visibleSelected === 0}>
          只导出可见已选（{visibleSelected}）
        </button>
        <button type="button" className="btn--primary" onClick={onExportAll} disabled={totalSelected === 0}>
          导出全部已选（{totalSelected}）
        </button>
      </div>
      <button type="button" className="btn--ghost summary__reset" onClick={onResetDemo}>
        重置演示（清选择并回到顶部）
      </button>
    </aside>
  );
}
