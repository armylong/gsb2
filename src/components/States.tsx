export function LoadingBox({ text = '资料加载中…' }: { text?: string }) {
  return (
    <div className="loading-box" role="status" aria-live="polite">
      <div className="loading-spinner" />
      {text}
    </div>
  )
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="notice unknown" role="alert">
      <div className="notice-title">加载失败</div>
      {message}
    </div>
  )
}
