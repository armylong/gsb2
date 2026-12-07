import { useWorkbench } from '../state/WorkbenchContext';
import type { SortKey } from '../engine/types';
import {
  IconCheck,
  IconExternal,
  IconRefresh,
  IconSearch,
  IconFile,
  IconImage,
} from './icons';

const SORT_LABELS: { value: SortKey; label: string }[] = [
  { value: 'order', label: '目录顺序（场景原始顺序）' },
  { value: 'name', label: '按文件名' },
  { value: 'size', label: '按大小（大→小）' },
  { value: 'mtime', label: '按修改时间（新→旧）' },
];

function FileGlyph({ kind }: { kind: string; name: string }) {
  return (
    <span className={`file-ico kind-${kind}`}>
      {kind === 'txt' ? <IconFile width={16} height={16} /> : <IconImage width={16} height={16} />}
    </span>
  );
}

export function DirectoryPanel() {
  const {
    dirFiles,
    filteredDir,
    dirQuery,
    setDirQuery,
    sortKey,
    changeSort,
    selected,
    toggleSelect,
    selectAllFiltered,
    clearSelection,
    selectedCount,
    applyExternalChange,
    revertExternalChange,
    externalChange,
    resetDirectory,
    caseMode,
  } = useWorkbench();

  const allFilteredSelected = filteredDir.length > 0 && filteredDir.every((f) => selected.has(f.id));

  return (
    <section className="panel" aria-label="模拟目录">
      <div className="panel-head">
        <span className="panel-title">
          <span className="title-ico">
            <IconFile width={17} height={17} />
          </span>
          模拟目录
        </span>
        <div className="panel-head-actions">
          <button className="btn btn-xs btn-ghost" onClick={resetDirectory} title="恢复为当前示例的初始假数据">
            <IconRefresh width={13} height={13} />
            重置
          </button>
        </div>
      </div>

      <div className="dir-tools">
        <div className="search-box">
          <IconSearch width={15} height={15} />
          <input
            className="input"
            placeholder="搜索文件名 / 类型，如 IMG、jpg"
            value={dirQuery}
            onChange={(e) => setDirQuery(e.target.value)}
            aria-label="搜索目录文件"
          />
        </div>
        <div className="dir-tool-row">
          <select
            className="select"
            value={sortKey}
            onChange={(e) => changeSort(e.target.value as SortKey)}
            aria-label="目录排序方式"
          >
            {SORT_LABELS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="select-all-line">
        <button
          className={`check-square ${allFilteredSelected ? 'checked' : ''}`}
          aria-label="全选当前筛选结果"
          aria-checked={allFilteredSelected}
          onClick={allFilteredSelected ? clearSelection : selectAllFiltered}
        >
          {allFilteredSelected && <IconCheck />}
        </button>
        <span>
          {allFilteredSelected ? '取消全选当前列表' : '全选当前筛选结果'}
          {dirQuery && <span style={{ color: 'var(--faint)' }}>（筛选 {filteredDir.length}/{dirFiles.length}）</span>}
        </span>
        <span style={{ marginLeft: 'auto', fontWeight: 700, color: 'var(--primary)' }}>
          已选 {selectedCount}
        </span>
      </div>

      <ul className="file-list" role="listbox" aria-label="目录文件列表">
        {filteredDir.map((f) => {
          const checked = selected.has(f.id);
          return (
            <li
              key={f.id}
              className={`file-row ${checked ? 'selected' : ''}`}
              onClick={() => toggleSelect(f.id)}
              role="option"
              aria-selected={checked}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleSelect(f.id);
                }
              }}
            >
              <button
                className={`check-square ${checked ? 'checked' : ''}`}
                tabIndex={-1}
                aria-label={`选择 ${f.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSelect(f.id);
                }}
              >
                {checked && <IconCheck />}
              </button>
              <FileGlyph kind={f.kind} name={f.name} />
              <div className="file-meta">
                <div className="file-name" title={f.name}>
                  {f.name}
                </div>
                <div className="file-sub">
                  <span>{f.sizeKb >= 1024 ? `${(f.sizeKb / 1024).toFixed(1)} MB` : `${f.sizeKb} KB`}</span>
                  <span>{f.mtime}</span>
                </div>
              </div>
            </li>
          );
        })}
        {filteredDir.length === 0 && (
          <li style={{ textAlign: 'center', color: 'var(--faint)', padding: '26px 10px', fontSize: 12.5 }}>
            没有匹配「{dirQuery}」的文件
          </li>
        )}
      </ul>

      <div className="dir-footer">
        <div className="dir-stat">
          <span>
            目录规则：<b>{caseMode === 'insensitive' ? '不区分大小写' : '区分大小写'}</b>
          </span>
          <span>共 {dirFiles.length} 个文件</span>
        </div>
        {externalChange ? (
          <button className="btn btn-warn btn-block" onClick={revertExternalChange}>
            <IconRefresh width={15} height={15} />
            撤销这次模拟的外部改动
          </button>
        ) : (
          <button className="btn btn-block" onClick={applyExternalChange} title="在生成清单后，模拟外部程序在预览期间改动目录">
            <IconExternal width={15} height={15} />
            模拟目录在预览后发生变化
          </button>
        )}
        <div style={{ fontSize: 11, color: 'var(--faint)', textAlign: 'center' }}>
          所有文件仅存在于浏览器内存中，刷新后恢复示例初始数据
        </div>
      </div>
    </section>
  );
}
