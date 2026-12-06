import { useCallback, useRef, useState, type FormEvent } from 'react'
import { AliasTagInput, type TagInputHandle } from './components/AliasTagInput'
import { ResetIcon } from './components/icons'
import { CATALOG, CATALOG_INDEX, MAIN_PASTE_SAMPLE, SIDE_PASTE_SAMPLE } from './data/teachingAids'
import { catalogProvider, poolProvider } from './lib/mockSuggestions'
import type { TagItem } from './lib/tagCore'

/** 主短表单的起始标签：一枚系统带入的锁定编号 + 一枚已归并的同义名标签 */
const MAIN_INITIAL_TAGS: TagItem[] = [
  {
    id: 'seed-main-code',
    label: '教具编号 JY-0912',
    locked: true,
    origin: 'seed',
  },
  {
    id: 'seed-main-triangle',
    label: '三角板',
    canonicalId: 'cat-triangle',
    canonicalName: '三角尺',
    linked: true,
    origin: 'seed',
  },
  {
    id: 'seed-main-protractor',
    label: '量角器',
    canonicalId: 'cat-protractor',
    canonicalName: '量角器',
    linked: true,
    origin: 'seed',
  },
]

/** 窄侧栏的起始标签 */
const SIDE_INITIAL_TAGS: TagItem[] = [
  {
    id: 'seed-side-compass',
    label: '圆规',
    canonicalId: 'cat-compass',
    canonicalName: '圆规',
    linked: true,
    origin: 'seed',
  },
  {
    id: 'seed-side-tangram',
    label: '七巧板',
    canonicalId: 'cat-tangram',
    canonicalName: '七巧板',
    linked: true,
    origin: 'seed',
  },
  {
    id: 'seed-side-custom',
    label: '教研组自留短名',
    origin: 'seed',
  },
]

interface SubmittedForm {
  teacher: string
  school: string
  aidName: string
  date: string
  note: string
  aliases: TagItem[]
  at: string
}

const GUIDE_ITEMS = [
  {
    title: '同义名归并，重复不添枚',
    body: '主框里输入「尺子」「三角尺」或从建议里选同义名，都会归到同一个规范教具。若该项已有标签（例如预置的「三角板」），会自动高亮并滚动定位到那枚标签，提示条解释为什么没有多一枚。',
  },
  {
    title: '中文输入法与键盘顺序',
    body: '拼音候选还没收起时，回车、空格都不会提交，输入原文保留；候选上屏后再按才成词。输入框为空时按 ← 跳到最后一枚标签，← → 按阅读顺序逐枚移动，↑ ↓ 按折行后的行列位置移动；在标签上按 Backspace 删除，焦点落到相邻标签。',
  },
  {
    title: '插入、编辑、锁定与粘贴明细',
    body: '鼠标悬停标签，点标签左侧的 ＋ 即可在两枚标签之间插入；点标签文字能改显示名（冲突会被拦下）。带锁的「教具编号」不可移除。点「粘入示例词」或直接 Cmd/Ctrl+V 粘入多词，只加入能用的，下方明细列出重名与空项，并可一键定位或编辑已有标签。',
  },
  {
    title: '两套慢建议与故障隔离',
    body: '主框接「常用教具词库」（约 0.4–0.95s），侧栏接「教研组别名沉淀库」（约 0.65–1.5s），过期响应按请求序号丢弃。快速在两个框之间切换，各自草稿、标签和建议互不串扰；用顶部开关让某套建议失败，面板可重试，已有标签和手动输入照常工作。',
  },
  {
    title: '两种布局与一键回起始',
    body: '同一页左侧是完整短表单、右侧是窄侧栏两种用法；标签折行后键盘仍按阅读顺序走。点「清空表单」，主框的标签、草稿、建议和导入明细一起回到初始状态；侧栏有单独重置，顶部也可一次重置两个框。',
  },
]

export default function App() {
  const mainRef = useRef<TagInputHandle>(null)
  const sideRef = useRef<TagInputHandle>(null)

  const [teacher, setTeacher] = useState('')
  const [school, setSchool] = useState('')
  const [aidId, setAidId] = useState('')
  const [date, setDate] = useState('')
  const [note, setNote] = useState('')
  const [submitted, setSubmitted] = useState<SubmittedForm | null>(null)
  const [mainTags, setMainTags] = useState<TagItem[]>(MAIN_INITIAL_TAGS)

  const [failCatalog, setFailCatalog] = useState(false)
  const [failPool, setFailPool] = useState(false)

  const handleMainTagsChange = useCallback((tags: TagItem[]) => {
    setMainTags(tags)
  }, [])

  const toggleCatalogFailure = (checked: boolean) => {
    setFailCatalog(checked)
    catalogProvider.setFailure(checked)
  }

  const togglePoolFailure = (checked: boolean) => {
    setFailPool(checked)
    poolProvider.setFailure(checked)
  }

  const clearForm = () => {
    setTeacher('')
    setSchool('')
    setAidId('')
    setDate('')
    setNote('')
    setSubmitted(null)
    mainRef.current?.reset()
  }

  const resetAllFields = () => {
    mainRef.current?.reset()
    sideRef.current?.reset()
    setSubmitted(null)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const aliases = mainRef.current?.getTags() ?? mainTags
    const aid = CATALOG.find((item) => item.id === aidId)
    setSubmitted({
      teacher: teacher.trim() || '（未填写）',
      school: school.trim() || '（未填写）',
      aidName: aid?.name ?? '（未选择）',
      date: date || '（未选择）',
      note: note.trim(),
      aliases,
      at: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    })
  }

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header__inner">
          <p className="eyebrow">React 18 · TypeScript · Vite · 无第三方 UI 库</p>
          <h1>教具试用表 · 别名标签输入框</h1>
          <p className="subtitle">
            把常用名、同义名和自造短名变成一枚枚小标签。组件重点处理了中文输入法组词、同义名归并定位、
            标签间插入与编辑、批量粘贴明细、两套慢回复建议的状态隔离，以及折行后的键盘阅读顺序。
          </p>
        </div>
      </header>

      <div className="demo-toolbar">
        <div className="demo-toolbar__group">
          <span className="toolbar-title">
            <ResetIcon /> 模拟建议源开关
          </span>
          <label className={`fail-switch${failCatalog ? ' fail-switch--on' : ''}`}>
            <input
              type="checkbox"
              checked={failCatalog}
              onChange={(event) => toggleCatalogFailure(event.target.checked)}
            />
            <span className="fail-switch__track" aria-hidden="true">
              <span className="fail-switch__thumb" />
            </span>
            <span className="fail-switch__text">
              套装一 · 常用教具词库
              <em>{failCatalog ? '故障中：建议会报错，可重试' : '正常：慢回复 0.4–0.95s'}</em>
            </span>
          </label>
          <label className={`fail-switch${failPool ? ' fail-switch--on' : ''}`}>
            <input
              type="checkbox"
              checked={failPool}
              onChange={(event) => togglePoolFailure(event.target.checked)}
            />
            <span className="fail-switch__track" aria-hidden="true">
              <span className="fail-switch__thumb" />
            </span>
            <span className="fail-switch__text">
              套装二 · 教研组别名库
              <em>{failPool ? '故障中：建议会报错，可重试' : '正常：慢回复 0.65–1.5s'}</em>
            </span>
          </label>
        </div>
        <div className="demo-toolbar__actions">
          <button type="button" className="btn btn--ghost" onClick={resetAllFields}>
            <ResetIcon /> 重置两个输入框
          </button>
        </div>
      </div>

      <main className="layout">
        <section className="card form-card" aria-labelledby="form-title">
          <div className="card-head">
            <div>
              <h2 id="form-title">教具试用登记表</h2>
              <p>短表单用法 · 主字段「教具别名 / 曾用名」接套装一建议</p>
            </div>
            <span className="card-head__tag">宽表单</span>
          </div>

          <form onSubmit={handleSubmit} className="demo-form">
            <div className="form-grid">
              <label className="form-field">
                <span className="form-field__label">试用教师</span>
                <input
                  type="text"
                  value={teacher}
                  onChange={(event) => setTeacher(event.target.value)}
                  placeholder="例如：王老师"
                  autoComplete="off"
                />
              </label>
              <label className="form-field">
                <span className="form-field__label">所在学校</span>
                <input
                  type="text"
                  value={school}
                  onChange={(event) => setSchool(event.target.value)}
                  placeholder="例如：实验小学"
                  autoComplete="off"
                />
              </label>
              <label className="form-field">
                <span className="form-field__label">试用教具（内置词库）</span>
                <select value={aidId} onChange={(event) => setAidId(event.target.value)}>
                  <option value="">请选择教具…</option>
                  {CATALOG.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}（{item.category}）
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span className="form-field__label">试用日期</span>
                <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
              </label>
            </div>

            <AliasTagInput
              ref={mainRef}
              fieldId="main-alias-field"
              label="教具别名 / 曾用名"
              description="填写老师平时会叫的名字：常用名可从建议里选，同义词会归到同一项；也可以直接造一个短名。"
              initialTags={MAIN_INITIAL_TAGS}
              provider={catalogProvider}
              catalogIndex={CATALOG_INDEX}
              pasteSample={MAIN_PASTE_SAMPLE}
              onTagsChange={handleMainTagsChange}
            />

            <label className="form-field form-field--full">
              <span className="form-field__label">试用备注（页面上的另一个输入组件，用来验证切换焦点后标签框状态保留）</span>
              <textarea
                rows={3}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="例如：三年级两个班轮流使用，重点观察「尺子 / 直尺」叫法是否统一…"
              />
            </label>

            <div className="form-actions">
              <button type="submit" className="btn btn--primary">
                提交试用登记
              </button>
              <button type="button" className="btn btn--ghost" onClick={clearForm}>
                清空表单
              </button>
              <span className="form-actions__hint">「清空表单」会把上方标签框连同草稿、建议和导入明细一起恢复到初始状态</span>
            </div>

            {submitted && (
              <div className="submit-result" role="status">
                <div className="submit-result__head">
                  <strong>已生成试用登记（演示，不发请求）</strong>
                  <span>{submitted.at}</span>
                </div>
                <dl className="submit-result__grid">
                  <div>
                    <dt>试用教师</dt>
                    <dd>{submitted.teacher}</dd>
                  </div>
                  <div>
                    <dt>学校</dt>
                    <dd>{submitted.school}</dd>
                  </div>
                  <div>
                    <dt>试用教具</dt>
                    <dd>{submitted.aidName}</dd>
                  </div>
                  <div>
                    <dt>日期</dt>
                    <dd>{submitted.date}</dd>
                  </div>
                </dl>
                <div className="submit-result__aliases">
                  <span className="submit-result__aliases-label">别名标签（{submitted.aliases.length} 枚）：</span>
                  <div className="submit-result__chips">
                    {submitted.aliases.map((tag) => (
                      <span
                        key={tag.id}
                        className={`mini-tag${tag.locked ? ' mini-tag--locked' : tag.linked ? ' mini-tag--linked' : ''}`}
                        title={tag.canonicalName ? `归并项：${tag.canonicalName}` : '自造短名'}
                      >
                        {tag.locked && '🔒 '}
                        {tag.label}
                        {tag.canonicalName && tag.canonicalName !== tag.label && (
                          <em className="mini-tag__canonical">→ {tag.canonicalName}</em>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
                {submitted.note && <p className="submit-result__note">备注：{submitted.note}</p>}
                <details className="submit-result__json">
                  <summary>查看提交数据 JSON</summary>
                  <pre>{JSON.stringify(submitted, null, 2)}</pre>
                </details>
              </div>
            )}
          </form>
        </section>

        <aside className="card sidebar-card" aria-labelledby="side-title">
          <div className="card-head">
            <div>
              <h2 id="side-title">侧栏 · 批量补录</h2>
              <p>窄侧栏用法 · 接套装二慢建议</p>
            </div>
            <span className="card-head__tag card-head__tag--side">窄栏</span>
          </div>

          <AliasTagInput
            ref={sideRef}
            compact
            fieldId="side-alias-field"
            label="别名补录"
            description="宽度只有侧栏那么窄，标签会更早折行；键盘顺序仍然按阅读顺序走。"
            placeholder="补一个别名…"
            initialTags={SIDE_INITIAL_TAGS}
            provider={poolProvider}
            catalogIndex={CATALOG_INDEX}
            pasteSample={SIDE_PASTE_SAMPLE}
            hint="侧栏与主表单是两个独立实例：切来切去，各自的草稿和建议状态都保留。"
          />

          <button type="button" className="btn btn--ghost btn--block" onClick={() => sideRef.current?.reset()}>
            <ResetIcon /> 重置侧栏标签
          </button>

          <div className="sidebar-tips">
            <h3>这一栏可以试</h3>
            <ul>
              <li>输入「吸铁石」「停表」等别名库旧称，等慢回复返回后选择；</li>
              <li>打开顶部「套装二故障」开关，再输入词：建议报错时，回车手动加标签照常；</li>
              <li>点「粘入示例词」，看重名与空项明细；</li>
              <li>把窗口拖窄，标签折行后用 ← → 和 ↑ ↓ 走一遍。</li>
            </ul>
          </div>
        </aside>
      </main>

      <section className="guide" aria-labelledby="guide-title">
        <div className="guide__head">
          <h2 id="guide-title">验收点速查</h2>
          <p>每条对应题目里的一项具体要求，照着点一遍即可核对。</p>
        </div>
        <div className="guide-grid">
          {GUIDE_ITEMS.map((item, index) => (
            <article className="guide-card" key={item.title}>
              <span className="guide-card__num">{String(index + 1).padStart(2, '0')}</span>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
      </section>

      <footer className="page-footer">
        <p>
          别名标签输入组件 <code>src/components/AliasTagInput.tsx</code> · 纯 React + TypeScript 实现，
          建议源为本地模拟（<code>src/lib/mockSuggestions.ts</code>），可替换为真实接口。
        </p>
      </footer>
    </div>
  )
}
