import { humidityStatus, formatRh } from './humidity.js'
import styles from './HumidityBadge.module.css'

// 共用组件: 完整站章节页和嵌入提示卡片都渲染它。
export default function HumidityBadge({ rh }) {
  const s = humidityStatus(rh)
  return (
    <span className={`${styles.badge} ${styles[s.level]}`}>
      {formatRh(rh)} · {s.label}
    </span>
  )
}
