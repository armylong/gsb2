import { createRoot } from 'react-dom/client'
import TipCard from './TipCard.jsx'
import { tips } from './tips.js'

// 嵌入公开 API: 宿主页面调用 mountTip(el, { tipId }) 挂载一条提示。
// 每次调用创建独立 React root —— 实例的内容与状态完全隔离。
export function mountTip(el, { tipId = 'humidity' } = {}) {
  const tip = tips[tipId]
  if (!tip) throw new Error(`unknown tipId: ${tipId}`)
  const root = createRoot(el)
  root.render(<TipCard tip={tip} />)
  return () => root.unmount()
}
