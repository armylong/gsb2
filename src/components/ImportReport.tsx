import type { ImportReport as ImportReportData } from '../lib/tagCore'
import type { TagItem } from '../lib/tagCore'
import { AlertIcon, CloseIcon, LocateIcon } from './icons'

interface ImportReportProps {
  report: ImportReportData
  tags: TagItem[]
  onLocate: (tagId: string) => void
  onEditExisting: (tagId: string) => void
  onClose: () => void
}

/**
 * 粘贴导入明细：只展示本次没被加入的条目（重名 / 空项），
 * 每条都能定位或直接编辑已有标签，把「处理重名和空项」的动作留给用户。
 */
export function ImportReport({ report, tags, onLocate, onEditExisting, onClose }: ImportReportProps) {
  const duplicateCount = report.issues.filter((i) => i.reason === 'duplicate').length
  const emptyCount = report.issues.filter((i) => i.reason === 'empty').length

  return (
    <section className="import-report" aria-label="粘贴导入明细">
      <header className="import-report__head">
        <div className="import-report__title">
          <AlertIcon />
          <strong>粘贴导入明细</strong>
          <span className="import-report__summary">
            共 {report.total} 段 · 已加入 {report.addedLabels.length} 枚 · 待处理 {report.issues.length} 条
            （重名 {duplicateCount} / 空项 {emptyCount}）
          </span>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="清空并关闭导入明细" title="清空明细">
          <CloseIcon />
        </button>
      </header>

      {report.addedLabels.length > 0 && (
        <div className="import-report__added">
          <span className="import-report__added-label">已加入：</span>
          {report.addedLabels.map((label, i) => (
            <span key={`${label}-${i}`} className="mini-tag mini-tag--added">
              {label}
            </span>
          ))}
        </div>
      )}

      {report.issues.length === 0 ? (
        <p className="import-report__clean">所有片段都成功加入，没有重名或空项。</p>
      ) : (
        <ul className="import-rows">
          {report.issues.map((issue) => {
            const existingStillThere = issue.existingTagId
              ? tags.some((t) => t.id === issue.existingTagId)
              : false
            return (
              <li key={issue.id} className={`import-row import-row--${issue.reason}`}>
                <div className="import-row__main">
                  <span className="import-row__raw" data-empty={issue.reason === 'empty'}>
                    {issue.raw.trim() === '' ? '（空项）' : issue.raw}
                  </span>
                  <span
                    className={`import-row__badge import-row__badge--${
                      issue.reason === 'empty' ? 'empty' : issue.duplicateKind === 'same-item' ? 'item' : 'text'
                    }`}
                  >
                    {issue.reason === 'empty'
                      ? '空项'
                      : issue.duplicateKind === 'same-item'
                        ? '同一项'
                        : '文字重名'}
                  </span>
                  {issue.batch && <span className="import-row__batch">本次粘贴内重复</span>}
                </div>
                <p className="import-row__msg">{issue.message}</p>
                {issue.reason === 'duplicate' && existingStillThere && issue.existingTagId && (
                  <div className="import-row__actions">
                    <button type="button" className="btn btn--tiny btn--outline" onClick={() => onLocate(issue.existingTagId!)}>
                      <LocateIcon /> 定位「{issue.existingLabel}」
                    </button>
                    <button
                      type="button"
                      className="btn btn--tiny btn--ghost"
                      onClick={() => onEditExisting(issue.existingTagId!)}
                    >
                      编辑已有标签
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <p className="import-report__foot">
        能用的词已经加入标签区；重名条目请定位到现有标签核对（同义名归并到同一教具），空项可忽略或整理后重新粘贴。
      </p>
    </section>
  )
}
