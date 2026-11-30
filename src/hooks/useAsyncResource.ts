import { useEffect, useRef, useState } from 'react'

export interface AsyncState<T> {
  status: 'loading' | 'ready' | 'error'
  data: T | null
  error: unknown
}

/**
 * 竞态安全的资源加载:
 * key 变化(或组件卸载)后, 旧请求即使晚回来也会被丢弃, 不能再 setState / 抢焦点。
 * 慢加载样例「听雨」配合快速后退就是靠这里的 cancelled 标志兜底。
 */
export function useAsyncResource<T>(key: string, loader: () => Promise<T>): AsyncState<T> {
  const [state, setState] = useState<AsyncState<T>>({
    status: 'loading',
    data: null,
    error: null,
  })
  const loaderRef = useRef(loader)
  loaderRef.current = loader

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading', data: null, error: null })

    loaderRef
      .current()
      .then((data) => {
        if (cancelled) return // 旧页面的结果, 直接丢弃
        setState({ status: 'ready', data, error: null })
      })
      .catch((error) => {
        if (cancelled) return
        setState({ status: 'error', data: null, error })
      })

    return () => {
      cancelled = true
    }
  }, [key])

  return state
}
