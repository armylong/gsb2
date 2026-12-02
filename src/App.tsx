import { useMemo, useRef, useState } from 'react'
import { MATERIALS } from './data'
import { SAMPLE_PURPOSE, SAMPLE_USAGES } from './sample'
import {
  buildChecklist,
  buildCreditLines,
  checkAll,
  type UsageReport,
} from './logic'
import {
  PURPOSE_LABEL,
  PURPOSE_RANK,
  type ConditionSet,
  type Issue,
  type Material,
  type Purpose,
  type Usage,
} from './types'

const PURPOSES: Purpose[] = ['classroom', 'board', 'public']

let usageSeq = 100

export default function App() {
  const [purpose, setPurpose] = useState<Purpose>(SAMPLE_PURPOSE)
  const [usages, setUsages] = useState<Usage[]>(SAMPLE_USAGES)
  const [chosenSet, setChosenSet] = useState<Record<string, string>>(() =>
    Object.fromEntries(MATERIALS.map((m) => [m.id, m.sets[0].id])),
  )
  const [selectedMaterialId, setSelectedMaterialId] = useState<string | null>(
    MATERIALS[0].id,
  )
  const [selectedUsageId, setSelectedUsageId] = useState<string | null>(null)
  const usageRefs = useRef(new Map<string, HTMLDivElement>())

  const reports = useMemo(
    () => checkAll(usages, MATERIALS, chosenSet, purpose),
    [usages, chosenSet, purpose],
  )
  const allIssues = useMemo(() => reports.flatMap((r) => r.issues), [reports])
  const creditLines = useMemo(() => buildCreditLines(reports), [reports])
  const done = allIssues.length === 0

  const setOf = (m: Material): ConditionSet =>
    m.sets.find((s) => s.id === chosenSet[m.id]) ?? m.sets[0]

  const locateUsage = (usageId: string) => {
    setSelectedUsageId(usageId)
    usageRefs.current
      .get(usageId)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const updateUsage = (id: string, patch: Partial<Usage>) =>
    setUsages((us) => us.map((u) => (u.id === id ? { ...u, ...patch } : u)))

  const removeUsage = (id: string) => {
    setUsages((us) => us.filter((u) => u.id !== id))
    if (selectedUsageId === id) setSelectedUsageId(null)
  }

  const addUsage = (materialId: string) => {
    const id = `u${usageSeq++}`
    setUsages((us) => [
      ...us,
      {
        id,
        materialId,
        slot: `新版块·引用${usages.length + 1}`,
        cropped: false,
        attribution: '',
      },
    ])
    setTimeout(() => locateUsage(id), 50)
  }

  const exportChecklist = () => {
    const md = buildChecklist(reports, creditLines, purpose)
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = '小报自查清单.md'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const selectedMaterial = MATERIALS.find((m) => m.id === selectedMaterialId)
  const selectedReport = reports.find((r) => r.usage.id === selectedUsageId)

  return (
    <div className="app">
      <header className="topbar">
        <h1>小报素材条件核对 <span className="tag">课堂练习 · 全部为假规则</span></h1>
        <div className="purpose-switch">
          <span>小报用途：</span>
          {PURPOSES.map((p) => (
            <button
              key={p}
              className={p === purpose ? 'active' : ''}
              onClick={() => setPurpose(p)}
            >
              {PURPOSE_LABEL[p]}
            </button>
          ))}
        </div>
        <div className={`overall ${done ? 'ok' : 'bad'}`}>
          {done ? '✅ 整份小报已齐' : `❌ 还有 ${allIssues.length} 条未解决`}
        </div>
        <button className="export" onClick={exportChecklist}>
          导出自查清单
        </button>
      </header>

      <main className="layout">
        <section className="col library">
          <h2>素材库</h2>
          {MATERIALS.map((m) => (
            <div
              key={m.id}
              className={`mat-card ${m.id === selectedMaterialId ? 'selected' : ''}`}
              onClick={() => setSelectedMaterialId(m.id)}
            >
              <img src={m.image} alt={m.title} />
              <div>
                <strong>{m.title}</strong>
                <div className="muted">{m.sets.length} 套条件</div>
              </div>
            </div>
          ))}
          {selectedMaterial && (
            <MaterialDetail
              material={selectedMaterial}
              chosenSetId={setOf(selectedMaterial).id}
              purpose={purpose}
              reports={reports.filter(
                (r) => r.material.id === selectedMaterial.id,
              )}
              onChooseSet={(setId) =>
                setChosenSet((c) => ({ ...c, [selectedMaterial.id]: setId }))
              }
              onAddUsage={() => addUsage(selectedMaterial.id)}
            />
          )}
        </section>

        <section className="col board">
          <h2>小报版面（用途：{PURPOSE_LABEL[purpose]}）</h2>
          {reports.map((r) => (
            <UsageCard
              key={r.usage.id}
              report={r}
              selected={r.usage.id === selectedUsageId}
              innerRef={(el) => {
                if (el) usageRefs.current.set(r.usage.id, el)
                else usageRefs.current.delete(r.usage.id)
              }}
              onSelect={() => setSelectedUsageId(r.usage.id)}
            />
          ))}
          {reports.length === 0 && <p className="muted">版面上还没有引用。</p>}

          {selectedReport && (
            <UsageEditor
              report={selectedReport}
              onUpdate={(patch) => updateUsage(selectedReport.usage.id, patch)}
              onRemove={() => removeUsage(selectedReport.usage.id)}
            />
          )}
        </section>

        <section className="col issues">
          <h2>冲突清单</h2>
          {allIssues.length === 0 && (
            <p className="ok-text">当前用途下没有冲突 🎉</p>
          )}
          {reports.flatMap((r) =>
            r.issues.map((issue, i) => (
              <button
                key={`${issue.usageId}-${issue.kind}-${i}`}
                className="issue"
                onClick={() => locateUsage(issue.usageId)}
              >
                <strong>
                  {r.usage.slot}《{r.material.title}》
                </strong>
                <span>{issue.message}</span>
                <em>点击定位到版面 →</em>
              </button>
            )),
          )}
        </section>
      </main>

      <section className="preview">
        <h2>预览 · 出处栏</h2>
        <div className="preview-body">
          <div className="preview-sheet">
            {reports.map((r) => (
              <span
                key={r.usage.id}
                className={`preview-chip ${r.issues.length ? 'bad' : ''}`}
                onClick={() => locateUsage(r.usage.id)}
              >
                {r.usage.slot}《{r.material.title}》
              </span>
            ))}
          </div>
          <div className="credits">
            <h3>出处</h3>
            {creditLines.length === 0 && <p className="muted">（无需列出）</p>}
            <ul>
              {creditLines.map((c) => (
                <li
                  key={c.key}
                  className={c.missing ? 'missing' : ''}
                  onClick={() => locateUsage(c.usageIds[0])}
                >
                  {c.text}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </div>
  )
}

/** 素材详情：逐套条件说明满足/欠缺，可换一套再算 */
function MaterialDetail(props: {
  material: Material
  chosenSetId: string
  purpose: Purpose
  reports: UsageReport[]
  onChooseSet: (setId: string) => void
  onAddUsage: () => void
}) {
  const { material, chosenSetId, purpose, reports } = props
  return (
    <div className="mat-detail">
      <h3>《{material.title}》的条件</h3>
      {material.sets.length > 1 && (
        <p className="muted">这张素材有 {material.sets.length} 套假条件，选用完整一套即可。</p>
      )}
      {material.sets.map((set) => {
        const rows = evaluateSet(set, purpose, reports)
        const allOk = rows.every((r) => r.ok)
        return (
          <label
            key={set.id}
            className={`set-card ${set.id === chosenSetId ? 'chosen' : ''}`}
          >
            <div className="set-head">
              <input
                type="radio"
                name={`set-${material.id}`}
                checked={set.id === chosenSetId}
                onChange={() => props.onChooseSet(set.id)}
              />
              <strong>{set.source}</strong>
              <span className={allOk ? 'ok-text' : 'bad-text'}>
                {allOk ? '当前全部满足' : '有欠缺'}
              </span>
            </div>
            <ul>
              {rows.map((r, i) => (
                <li key={i} className={r.ok ? 'ok-text' : 'bad-text'}>
                  {r.ok ? '✓' : '✗'} {r.text}
                </li>
              ))}
            </ul>
          </label>
        )
      })}
      <button onClick={props.onAddUsage}>把这张素材放进小报</button>
    </div>
  )
}

/** 逐条评估一套条件在当前用途下的满足情况 */
function evaluateSet(
  set: ConditionSet,
  purpose: Purpose,
  reports: UsageReport[],
): { ok: boolean; text: string }[] {
  const croppedCount = reports.filter((r) => r.usage.cropped).length
  const missingCredit = reports.filter((r) => !r.usage.attribution.trim()).length
  const rows: { ok: boolean; text: string }[] = []

  rows.push(
    set.allowCrop
      ? { ok: true, text: '允许裁切' }
      : croppedCount > 0
        ? { ok: false, text: `不允许裁切，但版面有 ${croppedCount} 处裁切了它` }
        : { ok: true, text: '不允许裁切（当前没人裁切，暂时满足）' },
  )

  const scopeOk = PURPOSE_RANK[purpose] <= PURPOSE_RANK[set.maxScope]
  rows.push({
    ok: scopeOk,
    text: `分享范围最多到「${PURPOSE_LABEL[set.maxScope]}」${
      scopeOk ? '' : `，当前用途「${PURPOSE_LABEL[purpose]}」超出`
    }`,
  })

  rows.push(
    set.requireAttribution
      ? missingCredit > 0
        ? { ok: false, text: `要求注明出处，还有 ${missingCredit} 处引用没填署名` }
        : { ok: true, text: '要求注明出处（均已填写）' }
      : { ok: true, text: '不要求注明出处' },
  )

  rows.push({
    ok: true,
    text: set.allowMergedCredit ? '出处栏允许与同来源合并' : '出处栏要求单独列出',
  })
  return rows
}

/** 版面上的一次引用卡片 */
function UsageCard(props: {
  report: UsageReport
  selected: boolean
  innerRef: (el: HTMLDivElement | null) => void
  onSelect: () => void
}) {
  const { report, selected } = props
  const bad = report.issues.length > 0
  return (
    <div
      ref={props.innerRef}
      className={`usage-card ${bad ? 'bad' : 'ok'} ${selected ? 'selected' : ''}`}
      onClick={props.onSelect}
    >
      <div className={`thumb ${report.usage.cropped ? 'cropped' : ''}`}>
        <img src={report.material.image} alt={report.material.title} />
      </div>
      <div className="usage-info">
        <strong>{report.usage.slot}</strong> 《{report.material.title}》
        <div className="muted">
          {report.usage.cropped ? '已裁切 · ' : '未裁切 · '}
          套用「{report.set.source}」
        </div>
        {bad ? (
          <div className="bad-text">{report.issues.length} 条未解决</div>
        ) : (
          <div className="ok-text">✓ 合规</div>
        )}
      </div>
    </div>
  )
}

/** 选中引用后的处理面板：移除 / 换素材 / 补署名 / 改裁切 */
function UsageEditor(props: {
  report: UsageReport
  onUpdate: (patch: Partial<Usage>) => void
  onRemove: () => void
}) {
  const { report } = props
  const { usage } = report
  return (
    <div className="usage-editor">
      <h3>
        处理：{usage.slot}《{report.material.title}》
      </h3>
      {report.issues.map((i: Issue, n) => (
        <div key={n} className="bad-text">
          ❌ {i.message}
        </div>
      ))}
      <div className="editor-row">
        <label>
          换一张素材：
          <select
            value={usage.materialId}
            onChange={(e) => props.onUpdate({ materialId: e.target.value })}
          >
            {MATERIALS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={usage.cropped}
            onChange={(e) => props.onUpdate({ cropped: e.target.checked })}
          />
          这次引用裁切图片
        </label>
      </div>
      <div className="editor-row">
        <label className="grow">
          补署名：
          <input
            type="text"
            placeholder="例如：摄影：王同学"
            value={usage.attribution}
            onChange={(e) => props.onUpdate({ attribution: e.target.value })}
          />
        </label>
        <button className="danger" onClick={props.onRemove}>
          移除这次使用
        </button>
      </div>
    </div>
  )
}
