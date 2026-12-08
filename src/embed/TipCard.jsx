import { useState } from 'react'
import HumidityBadge from '../shared/HumidityBadge.jsx'
import { humidityStatus } from '../shared/humidity.js'
import styles from './TipCard.module.css'

// 单个提示卡片。每个实例挂在独立 React root 上, state 互不影响。
export default function TipCard({ tip }) {
  const [read, setRead] = useState(false)
  const [acks, setAcks] = useState(0)
  const s = humidityStatus(tip.rh)
  return (
    <div className={`${styles.card} ${read ? styles.read : ''}`} data-tip-card>
      <div className={styles.head}>
        <strong>{tip.title}</strong>
        <HumidityBadge rh={tip.rh} />
      </div>
      <p className={styles.body}>{tip.body}</p>
      <p className={styles.advice}>{s.advice}</p>
      <div className={styles.actions}>
        <button data-action="read" onClick={() => setRead((v) => !v)}>
          {read ? '标为未读' : '标为已读'}
        </button>
        <button data-action="ack" onClick={() => setAcks((n) => n + 1)}>
          知道了 ({acks})
        </button>
      </div>
    </div>
  )
}
