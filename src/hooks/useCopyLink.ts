import { useCallback, useState } from 'react'

// 复制链接的小工具: 成功后给一段短暂反馈, 供按钮显示「已复制」
export function useCopyLink() {
  const [copied, setCopied] = useState(false)

  const copy = useCallback(async (path: string) => {
    const url = `${window.location.origin}${path}`
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // 剪贴板权限被拒时退回老办法
      const ta = document.createElement('textarea')
      ta.value = url
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }, [])

  return { copied, copy }
}
