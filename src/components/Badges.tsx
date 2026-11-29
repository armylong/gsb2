import type { ReviewStatus } from '../types'

export function StatusBadge({ status }: { status: ReviewStatus }) {
  const map: Record<ReviewStatus, { text: string; cls: string }> = {
    pending: { text: '待复核', cls: 'badge-pending' },
    recheck: { text: '需重核', cls: 'badge-recheck' },
    confirmed: { text: '已复核', cls: 'badge-confirmed' },
  }
  const { text, cls } = map[status]
  return <span className={`badge ${cls}`}>{text}</span>
}

export function FrozenBadge() {
  return <span className="badge badge-frozen">已冻结</span>
}

export function ProvisionalBadge() {
  return <span className="badge badge-provisional">排序暂定</span>
}

export function TieBadge() {
  return <span className="badge badge-tie">正式同分</span>
}
