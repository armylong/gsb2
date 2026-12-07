import { useMemo, useState } from 'react'
import type { LabStore } from '../../state/useLabStore'
import type { Snapshot, TransformDoc, EvalResult } from '../../state/types'
import { evaluate } from '../../state/engine'
import { analyzeVertexPermutation, compareDocs, type CompareResult } from '../../state/compare'
import { MiniFigure } from '../canvas/MiniFigure'

interface Side {
  doc: TransformDoc
  evalResult: EvalResult
  name: string
}

const Verdict = ({ r }: { r: CompareResult }) => {
  if (!r.sameCount) {
    return (
      <div className="verdict bad">
        两份最终图的顶点数不同，无法逐点对照。
      </div>
    )
  }
  if (r.sameIndexCoincide) {
    return (
      <div className="verdict ok">
        ✅ 按顶点编号逐点完全重合：每一个对应顶点都落在同一个位置，两个过程的结果相同。
      </div>
    )
  }
  if (r.geometricallyCoincide && !r.permutationIsIdentity) {
    return (
      <div className="verdict warn">
        ⚠ 图形轮廓逐点集合完全重合，但对应顶点已经换位——形状一样，顶点的对应关系不同。
        这正是"翻转不改变图形、却改变了顶点顺序"的情形。
      </div>
    )
  }
  if (r.geometricallyCoincide) {
    return <div className="verdict ok">✅ 几何上重合。</div>
  }
  return (
    <div className="verdict bad">
      ❌ 最终图不重合：两种操作次序（或两种参照系）没有把图形送到同一个地方。
      对照下方每对顶点的距离可以看到偏差出在哪个点。
    </div>
  )
}

export const ComparePanel = ({ store }: { store: LabStore }) => {
  const [snapName, setSnapName] = useState('')
  const [sideAId, setSideAId] = useState<string>('current')
  const [sideBId, setSideBId] = useState<string>('')

  const sides = useMemo<Array<{ id: string; name: string; snap?: Snapshot }>>(() => [
    { id: 'current', name: '当前工作区' },
    ...store.snapshots.map((s) => ({ id: s.id, name: s.name, snap: s })),
  ], [store.snapshots])

  const resolve = (id: string): Side | null => {
    if (id === 'current') return { doc: store.doc, evalResult: store.evalResult, name: '当前工作区' }
    const snap = store.snapshots.find((s) => s.id === id)
    if (!snap) return null
    return { doc: snap.doc, evalResult: evaluate(snap.doc), name: snap.name }
  }

  const sideA = resolve(sideAId)
  const sideB = resolve(sideBId)
  const result = useMemo(
    () => (sideA && sideB ? compareDocs(sideA.doc, sideA.evalResult, sideB.doc, sideB.evalResult) : null),
    [sideA, sideB],
  )
  const perm = useMemo(() => analyzeVertexPermutation(store.doc, store.evalResult), [store.doc, store.evalResult])

  return (
    <div>
      <div className="card">
        <h3>当前过程自身：初始图 → 最终图的顶点去向</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          不依赖快照，直接检查这条过程把每个顶点送到了初始图的哪个位置——
          用来识别「图形轮廓没变、对应顶点却换位」的翻转。
        </p>
        {perm.coincideAsSet ? (
          perm.identity ? (
            <div className="verdict ok" style={{ marginBottom: 8 }}>
              ✅ 最终图与初始图点集重合，且每个顶点都回到自己原来的位置。
            </div>
          ) : (
            <div className="verdict warn" style={{ marginBottom: 8 }}>
              ⚠ 轮廓逐点重合，但有顶点换位：
              {perm.entries.filter((e) => e.swapped).map((e) => ` ${e.vertexLabel}→${e.landsOnLabel}`).join('，')}
            </div>
          )
        ) : (
          <div className="verdict bad" style={{ marginBottom: 8 }}>
            最终图与初始图的点集不重合（图形被送到了别处）。
          </div>
        )}
        <table className="coords">
          <thead>
            <tr><th>顶点</th><th>最终落在初始谁的位置</th><th>是否换位</th></tr>
          </thead>
          <tbody>
            {perm.entries.map((e) => (
              <tr key={e.vertexLabel}>
                <td>{e.vertexLabel}</td>
                <td>{e.landsOnLabel ?? '—（无重合点）'}</td>
                <td>{e.swapped ? '⚠ 换位' : '原位'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3>另存一条操作过程</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          把当前过程完整存成快照（含顶点、操作、参照系选择），之后修改工作区也不影响快照，
          可随时取出来并排对照。
        </p>
        <div className="row">
          <input
            className="grow"
            placeholder="快照名称，如：先翻再转"
            value={snapName}
            onChange={(e) => setSnapName(e.target.value)}
          />
          <button
            className="primary"
            onClick={() => {
              const name = snapName.trim() || `快照 ${store.snapshots.length + 1}`
              store.addSnapshot(name)
              setSnapName('')
              if (!sideBId) setSideBId('')
            }}
          >
            存为快照
          </button>
        </div>
        {store.snapshots.length === 0 && <p className="muted">还没有快照。</p>}
        {store.snapshots.map((s) => (
          <div className="snapshot-item" key={s.id}>
            <span className="grow">
              <strong>{s.name}</strong>
              <br />
              <span className="muted">
                {s.doc.vertices.length} 个顶点 · {s.doc.operations.length} 步 · {new Date(s.createdAt).toLocaleString('zh-CN')}
              </span>
            </span>
            <button className="small-btn" onClick={() => store.replaceDoc(structuredClone(s.doc))}>载入</button>
            <button className="small-btn danger" onClick={() => store.removeSnapshot(s.id)}>删</button>
          </div>
        ))}
      </div>

      <div className="card">
        <h3>并排对照</h3>
        <div className="compare-grid">
          <div>
            <label className="muted">左侧过程</label>
            <select value={sideAId} onChange={(e) => setSideAId(e.target.value)}>
              {sides.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="muted">右侧过程</label>
            <select value={sideBId} onChange={(e) => setSideBId(e.target.value)}>
              <option value="">（选择快照或当前工作区）</option>
              {sides.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        </div>

        {result && sideA && sideB && (
          <>
            <div style={{ height: 10 }} />
            <Verdict r={result} />
            <div className="compare-grid">
              <div className="ws-mini" style={{ margin: 0 }}>
                <div className="muted" style={{ marginBottom: 4 }}>{sideA.name}（最终图）</div>
                <MiniFigure doc={sideA.doc} evalResult={sideA.evalResult} width={250} height={210} />
              </div>
              <div className="ws-mini" style={{ margin: 0 }}>
                <div className="muted" style={{ marginBottom: 4 }}>{sideB.name}（最终图）</div>
                <MiniFigure doc={sideB.doc} evalResult={sideB.evalResult} width={250} height={210} />
              </div>
            </div>

            <h3 style={{ marginTop: 12 }}>逐点距离（按顶点编号配对）</h3>
            <table className="coords">
              <thead>
                <tr><th>左顶点</th><th>右顶点</th><th>距离</th><th>是否重合</th></tr>
              </thead>
              <tbody>
                {result.pairs.map((p) => (
                  <tr key={p.index}>
                    <td>{p.labelA}</td>
                    <td>{p.labelB}</td>
                    <td>{p.distance < 1e-6 ? '0' : p.distance.toFixed(4)}</td>
                    <td>{p.coincide ? '✅' : '❌'}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {result.bestPermutation && !result.permutationIsIdentity && (
              <>
                <h3 style={{ marginTop: 12 }}>最优顶点对应（几何配对）</h3>
                <table className="coords">
                  <thead>
                    <tr><th>左侧顶点</th><th>对应到右侧</th></tr>
                  </thead>
                  <tbody>
                    {sideA.doc.vertices.map((v, i) => (
                      <tr key={v.id}>
                        <td>{v.label}</td>
                        <td>
                          {sideB.doc.vertices[result.bestPermutation![i]]?.label ?? '—'}
                          {result.bestPermutation![i] !== i && <span className="badge approx" style={{ marginLeft: 6 }}>换位</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </>
        )}
        {!result && (
          <p className="muted" style={{ marginBottom: 0 }}>
            在左右两侧各选一条过程即可开始对照。可先把当前过程存成快照，再改操作次序后与快照对照。
          </p>
        )}
      </div>
    </div>
  )
}
