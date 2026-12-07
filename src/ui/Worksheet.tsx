import type { LabStore } from '../state/useLabStore'
import { MiniFigure } from './canvas/MiniFigure'
import { formatPoint } from '../math/geometry'

export const Worksheet = ({ store, onBack }: { store: LabStore; onBack: () => void }) => {
  const { doc, evalResult, mode } = store
  const enabledCount = doc.operations.filter((o) => o.enabled).length

  return (
    <div className="worksheet-page">
      <div className="no-print" style={{ marginBottom: 16 }}>
        <button onClick={onBack}>← 返回实验室</button>
        <button className="primary" style={{ marginLeft: 8 }} onClick={() => window.print()}>
          打印 / 另存为 PDF
        </button>
        <span className="muted" style={{ marginLeft: 12 }}>
          打印内容只包含下方练习单，不含操作界面。
        </span>
      </div>

      <h2>平面变换练习单：{doc.title}</h2>
      <p>
        班级：__________　姓名：__________　日期：__________
      </p>

      <div className="card" style={{ border: '1px solid #cbd5e1' }}>
        <h3>一、操作过程</h3>
        <table className="coords" style={{ textAlign: 'left' }}>
          <thead>
            <tr>
              <th style={{ width: 44 }}>步</th>
              <th>操作</th>
              <th style={{ width: 90 }}>参照系</th>
              <th>参数</th>
            </tr>
          </thead>
          <tbody>
            {doc.operations.map((op, i) => {
              const params =
                op.kind === 'translate' ? `平移 (dx, dy) = (${op.dx}, ${op.dy})`
                : op.kind === 'rotate' ? `绕 (${op.cx}, ${op.cy}) 旋转 ${op.angle}°（逆时针为正）`
                : op.lineMode === 'angle'
                  ? `沿过 (${op.ax}, ${op.ay})、与 x 轴成 ${op.angle}° 的直线翻转`
                  : `沿过 (${op.ax}, ${op.ay}) 与 (${op.bx}, ${op.by}) 的直线翻转`
              return (
                <tr key={op.id} style={{ opacity: op.enabled ? 1 : 0.45 }}>
                  <td>{i + 1}</td>
                  <td>{op.label}{!op.enabled && '（已关闭）'}</td>
                  <td>{op.frame === 'paper' ? '纸面原轴' : '随图轴'}</td>
                  <td>{params}</td>
                </tr>
              )
            })}
            {doc.operations.length === 0 && (
              <tr><td colSpan={4}>暂无操作</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card" style={{ border: '1px solid #cbd5e1' }}>
        <h3>二、分步小图（共 {enabledCount} 个有效操作）</h3>
        <div className="ws-grid-row">
          {evalResult.steps.map((_, i) => {
            const op = i === 0 ? null : doc.operations[i - 1]
            const title = i === 0 ? '初始图' : `第 ${i} 步：${op?.label ?? ''}${op && !op.enabled ? '（关闭）' : ''}`
            return (
              <div className="ws-mini" key={i}>
                <div style={{ fontWeight: 600, marginBottom: 4, fontSize: 12.5 }}>{title}</div>
                <MiniFigure
                  doc={doc}
                  evalResult={evalResult}
                  stepIndex={i}
                  width={230}
                  height={190}
                  traceVertexId={doc.traceVertexId}
                />
                <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
                  {doc.vertices.map((v) => {
                    const p = evalResult.steps[i].paper[v.id]
                    return p ? `${v.label} ${formatPoint(p, mode)}` : ''
                  }).filter(Boolean).join('　')}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="card" style={{ border: '1px solid #cbd5e1' }}>
        <h3>三、思考题</h3>
        <ol style={{ paddingLeft: 20, lineHeight: 2 }}>
          <li>把第一步和最后一步的操作次序对调，最终图还能和原来逐点重合吗？先猜，再在软件里验证。</li>
          <li>任选一个操作，把它的参照系从「纸面原轴」改成「随图轴」，哪几步的结果发生了变化？为什么？</li>
          <li>追踪点 {doc.traceVertexId ? doc.vertices.find((v) => v.id === doc.traceVertexId)?.label : 'A'} 的轨迹，用直尺在小图上量一量：每一步它到旋转中心（或翻转直线）的距离是否保持不变？</li>
          <li>如果图形沿自身对称轴翻转，轮廓没有变，但哪些顶点互换了位置？</li>
        </ol>
      </div>

      <p className="muted" style={{ marginTop: 18 }}>
        读数模式：{mode === 'exact' ? '精确根式/分数' : mode === 'decimal' ? '小数近似' : '整数（四舍五入读数，内部坐标未取整）'}
        ；本练习单由「平面变换实验室」生成。
      </p>
    </div>
  )
}
