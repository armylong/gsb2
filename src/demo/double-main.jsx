import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { mountTip } from '../embed/widget.jsx'

// 宿主演示页: 两个并排嵌入实例 + 宿主自身的页面切换。
// 两个实例用不同 tipId(独立内容), 各自独立 root(独立状态);
// 宿主切换 tab 时嵌入实例保持挂载, 状态不受影响。
function Host() {
  const [tab, setTab] = useState('A')
  const slot1 = useRef(null)
  const slot2 = useRef(null)

  useEffect(() => {
    const unmount1 = mountTip(slot1.current, { tipId: 'humidity' })
    const unmount2 = mountTip(slot2.current, { tipId: 'string' })
    return () => { unmount1(); unmount2() }
  }, [])

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 900, margin: '0 auto' }}>
      <h1>宿主演示页 · 双嵌入</h1>
      <div style={{ marginBottom: 12 }}>
        <button data-tab="A" onClick={() => setTab('A')}>宿主页面 A</button>
        <button data-tab="B" onClick={() => setTab('B')} style={{ marginLeft: 8 }}>宿主页面 B</button>
        <span data-host-tab style={{ marginLeft: 12, color: '#666' }}>当前: {tab}</span>
      </div>
      <p>{tab === 'A' ? '这是宿主页面 A 的内容。' : '这是宿主页面 B 的内容 —— 切换后下方两条提示的状态应保持不变。'}</p>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <div ref={slot1} />
        <div ref={slot2} />
      </div>
    </div>
  )
}

createRoot(document.getElementById('host-root')).render(<Host />)
