import { useCopyLink } from '../hooks/useCopyLink'

// 分享当前 URL(含公开 query, 不含任何私人数据)
export default function ShareButton({ path, label = '复制分享链接' }: { path: string; label?: string }) {
  const { copied, copy } = useCopyLink()
  return (
    <button type="button" className="btn" onClick={() => copy(path)}>
      {copied ? '已复制, 可粘贴到新窗口' : label}
    </button>
  )
}
