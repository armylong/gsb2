import { useState } from 'react'
import type { LabStore } from '../../state/useLabStore'
import type { Operation } from '../../state/types'

const FrameSeg = ({ value, onChange, index }: {
  value: Operation['frame']
  onChange: (f: Operation['frame']) => void
  index: number
}) => (
  <div className="seg" role="group" aria-label="参照系">
    <button
      className={value === 'paper' ? 'active' : ''}
      onClick={() => onChange('paper')}
      title={`第 ${index + 1} 步以纸面原来的坐标轴为参照`}
    >
      纸面原轴
    </button>
    <button
      className={value === 'moving' ? 'active' : ''}
      onClick={() => onChange('moving')}
      title={`第 ${index + 1} 步以上一步随图转到的位置为参照`}
    >
      随图轴
    </button>
  </div>
)

const Field = ({ label, value, onChange, invalid, width }: {
  label: string
  value: string
  onChange: (v: string) => void
  invalid?: boolean
  width?: number
}) => (
  <div className="row">
    <label>{label}</label>
    <input
      className={`grow${invalid ? ' invalid' : ''}`}
      value={value}
      style={width ? { maxWidth: width } : undefined}
      onChange={(e) => onChange(e.target.value)}
      inputMode="text"
    />
  </div>
)

const OpCard = ({ store, op, index }: { store: LabStore; op: Operation; index: number }) => {
  const [dragOver, setDragOver] = useState(false)
  const err = store.evalResult.errors[op.id]
  const flashing = store.flash?.opIds?.includes(op.id) ?? false

  const patch = (p: Partial<Operation>): void => store.updateOperation(op.id, p)

  return (
    <div
      className={`op-card${op.enabled ? '' : ' off'}${flashing ? ' flash' : ''}${dragOver ? ' op-dragover' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/op-index', String(index))
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        const from = Number(e.dataTransfer.getData('text/op-index'))
        if (!Number.isNaN(from) && from !== index) store.reorder(from, index)
      }}
    >
      <div className="op-head">
        <span className="drag-handle" title="拖动重排">⠿</span>
        <span className="name">
          <input value={op.label} onChange={(e) => patch({ label: e.target.value } as Partial<Operation>)} />
        </span>
        <button
          className="small-btn"
          onClick={() => store.toggleOperation(op.id)}
          title={op.enabled ? '暂时关掉这一步' : '重新启用这一步'}
        >
          {op.enabled ? '关闭' : '启用'}
        </button>
        <button className="small-btn danger" onClick={() => store.removeOperation(op.id)}>删除</button>
      </div>

      <div className="row">
        <FrameSeg value={op.frame} onChange={(f) => store.setOperationFrame(index, f)} index={index} />
        <span className={`badge ${op.frame}`}>
          {op.frame === 'paper' ? '相对纸面' : '相对随图'}
        </span>
      </div>

      {op.kind === 'translate' && (
        <>
          <Field label="dx" value={op.dx} onChange={(v) => patch({ dx: v } as Partial<Operation>)} invalid={!!err} />
          <Field label="dy" value={op.dy} onChange={(v) => patch({ dy: v } as Partial<Operation>)} invalid={!!err} />
        </>
      )}

      {op.kind === 'rotate' && (
        <>
          <div className="row">
            <label>中心</label>
            <input className="grow" value={op.cx} onChange={(e) => patch({ cx: e.target.value } as Partial<Operation>)} />
            <span style={{ color: '#94a3b8' }}>,</span>
            <input className="grow" value={op.cy} onChange={(e) => patch({ cy: e.target.value } as Partial<Operation>)} />
          </div>
          <Field label="角度°" value={op.angle} onChange={(v) => patch({ angle: v } as Partial<Operation>)} invalid={!!err} />
          <div className="muted">逆时针为正；15° 的整数倍使用精确根式运算。</div>
        </>
      )}

      {op.kind === 'reflect' && (
        <>
          <div className="row">
            <label>过点 A</label>
            <input className="grow" value={op.ax} onChange={(e) => patch({ ax: e.target.value } as Partial<Operation>)} />
            <span style={{ color: '#94a3b8' }}>,</span>
            <input className="grow" value={op.ay} onChange={(e) => patch({ ay: e.target.value } as Partial<Operation>)} />
          </div>
          <div className="row">
            <label>定线方式</label>
            <select
              className="grow"
              value={op.lineMode}
              onChange={(e) => patch({ lineMode: e.target.value } as Partial<Operation>)}
            >
              <option value="angle">方向角（与 x 轴夹角）</option>
              <option value="twoPoints">第二个点 B</option>
            </select>
          </div>
          {op.lineMode === 'angle' ? (
            <Field label="角度°" value={op.angle} onChange={(v) => patch({ angle: v } as Partial<Operation>)} invalid={!!err} />
          ) : (
            <div className="row">
              <label>点 B</label>
              <input className="grow" value={op.bx} onChange={(e) => patch({ bx: e.target.value } as Partial<Operation>)} />
              <span style={{ color: '#94a3b8' }}>,</span>
              <input className="grow" value={op.by} onChange={(e) => patch({ by: e.target.value } as Partial<Operation>)} />
            </div>
          )}
        </>
      )}

      {err && <div className="hint" style={{ margin: '6px 0 0' }}>⚠ {err}，本步暂按恒等处理</div>}
    </div>
  )
}

export const OperationPanel = (props: { store: LabStore }) => {
  const { store } = props
  return (
    <div>
      <div className="card">
        <h3>添加操作（按添加顺序依次作用）</h3>
        <div className="row">
          <button className="primary" onClick={() => store.addOperation('translate')}>＋ 平移</button>
          <button className="primary" onClick={() => store.addOperation('rotate')}>＋ 旋转</button>
          <button className="primary" onClick={() => store.addOperation('reflect')}>＋ 沿直线翻转</button>
        </div>
        <p className="muted" style={{ marginBottom: 0 }}>
          卡片可拖动重排；「关闭」只临时停用不删除。改参照系后，从该步起受影响的卡片会黄色闪烁。
        </p>
      </div>

      {store.doc.operations.length === 0 && (
        <div className="card"><p className="muted" style={{ margin: 0 }}>还没有操作，先在上方添加一个翻转或旋转。</p></div>
      )}

      {store.doc.operations.map((op, i) => (
        <OpCard key={op.id} store={store} op={op} index={i} />
      ))}
    </div>
  )
}
