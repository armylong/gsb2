// 主应用：文档状态、撤销/重做、导入导出、左右两栏布局
import { useEffect, useState } from 'react'
import type { Doc, RuleSet, VersionKey } from './kerning/types'
import { uid } from './kerning/types'
import {
  advanceOf,
  describeSource,
  findConflicts,
  resolveKern,
} from './kerning/engine'
import type { TrialRule } from './kerning/engine'
import { initialDoc, SAMPLE_TIGHT, SAMPLE_WORDS } from './kerning/initial'
import { ProofView } from './components/ProofView'
import type { Selection } from './components/ProofView'
import { NarrowFrame } from './components/NarrowFrame'
import { FontEditor, GroupEditor, RulesEditor } from './components/Editors'
import { TrialPanel } from './components/TrialPanel'
import { VersionPanel } from './components/VersionPanel'

/** 每次文档变更后：无冲突的版本把当前规则记为最近一次可用结果 */
function normalizeDoc(d: Doc): Doc {
  const fix = (v: { rules: RuleSet; lastGood: RuleSet }) =>
    findConflicts(v.rules).length === 0 && v.lastGood !== v.rules
      ? { rules: v.rules, lastGood: v.rules }
      : v
  return { ...d, versions: { A: fix(d.versions.A), B: fix(d.versions.B) } }
}

function setActiveRules(d: Doc, rules: RuleSet): Doc {
  return {
    ...d,
    versions: { ...d.versions, [d.activeVersion]: { ...d.versions[d.activeVersion], rules } },
  }
}

export default function App() {
  const [doc, setDoc] = useState<Doc>(initialDoc)
  const [past, setPast] = useState<Doc[]>([])
  const [future, setFuture] = useState<Doc[]>([])
  const [sel, setSel] = useState<Selection | null>(null)
  const [marks, setMarks] = useState<Map<number, 'changed' | 'masked'>>(new Map())

  /** 所有会改动校样/分组/规则的操作都走这里，保证撤销时一起恢复 */
  const update = (fn: (d: Doc) => Doc) => {
    const next = normalizeDoc(fn(doc))
    if (next === doc) return
    setPast([...past.slice(-49), doc])
    setFuture([])
    setDoc(next)
  }

  const undo = () => {
    if (!past.length) return
    const prev = past[past.length - 1]
    setPast(past.slice(0, -1))
    setFuture([doc, ...future].slice(0, 50))
    setDoc(prev)
  }
  const redo = () => {
    if (!future.length) return
    const [next, ...rest] = future
    setPast([...past, doc])
    setFuture(rest)
    setDoc(next)
  }

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  const active = doc.versions[doc.activeVersion]
  const conflicts = findConflicts(active.rules)
  const eff = conflicts.length ? active.lastGood : active.rules

  const setText = (t: string) => setDoc({ ...doc, text: t.toUpperCase() })

  const onGlyphClick = (i: number) => {
    setSel((s) => {
      if (!s) return { a: i, b: i }
      if (s.a === s.b) {
        if (i === s.a + 1) return { a: s.a, b: i }
        if (i === s.a - 1) return { a: i, b: s.a }
        return { a: i, b: i }
      }
      return { a: i, b: i }
    })
  }

  const applyTrial = (t: TrialRule) =>
    update((d) => {
      const rules = d.versions[d.activeVersion].rules
      if (t.kind === 'pair') {
        const existing = rules.pairOverrides.find((o) => o.left === t.left && o.right === t.right)
        const pairOverrides = existing
          ? rules.pairOverrides.map((o) => (o === existing ? { ...o, value: t.value } : o))
          : [...rules.pairOverrides, { id: uid(), left: t.left, right: t.right, value: t.value }]
        return setActiveRules(d, { ...rules, pairOverrides })
      }
      const existing = rules.groupRules.find(
        (r) => r.leftGroupId === t.leftGroupId && r.rightGroupId === t.rightGroupId,
      )
      const groupRules = existing
        ? rules.groupRules.map((r) => (r === existing ? { ...r, value: t.value } : r))
        : [
            ...rules.groupRules,
            { id: uid(), leftGroupId: t.leftGroupId, rightGroupId: t.rightGroupId, value: t.value },
          ]
      return setActiveRules(d, { ...rules, groupRules })
    })

  const copyRule = (kind: 'group' | 'pair', ruleId: string) =>
    update((d) => {
      const other: VersionKey = d.activeVersion === 'A' ? 'B' : 'A'
      const from = d.versions[other].rules
      const to = d.versions[d.activeVersion].rules
      if (kind === 'pair') {
        const r = from.pairOverrides.find((x) => x.id === ruleId)
        if (!r) return d
        const existing = to.pairOverrides.find((x) => x.left === r.left && x.right === r.right)
        const pairOverrides = existing
          ? to.pairOverrides.map((x) => (x === existing ? { ...x, value: r.value } : x))
          : [...to.pairOverrides, { id: uid(), left: r.left, right: r.right, value: r.value }]
        return setActiveRules(d, { ...to, pairOverrides })
      }
      const r = from.groupRules.find((x) => x.id === ruleId)
      if (!r) return d
      const fl = from.leftGroups.find((g) => g.id === r.leftGroupId)
      const fr = from.rightGroups.find((g) => g.id === r.rightGroupId)
      if (!fl || !fr) return d
      let leftGroups = to.leftGroups
      let rightGroups = to.rightGroups
      let lg = leftGroups.find((g) => g.name === fl.name)
      if (!lg) {
        lg = { id: uid(), name: fl.name, chars: fl.chars }
        leftGroups = [...leftGroups, lg]
      }
      let rg = rightGroups.find((g) => g.name === fr.name)
      if (!rg) {
        rg = { id: uid(), name: fr.name, chars: fr.chars }
        rightGroups = [...rightGroups, rg]
      }
      const existing = to.groupRules.find(
        (x) => x.leftGroupId === lg!.id && x.rightGroupId === rg!.id,
      )
      const groupRules = existing
        ? to.groupRules.map((x) => (x === existing ? { ...x, value: r.value } : x))
        : [...to.groupRules, { id: uid(), leftGroupId: lg.id, rightGroupId: rg.id, value: r.value }]
      return setActiveRules(d, { ...to, leftGroups, rightGroups, groupRules })
    })

  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ app: 'kerning-proof', version: 1, doc }, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'kerning-proof.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const importJson = (file: File) => {
    file
      .text()
      .then((t) => {
        const data = JSON.parse(t)
        const d: Doc = data.doc ?? data
        if (!d.versions || !Array.isArray(d.font) || typeof d.text !== 'string')
          throw new Error('bad format')
        update(() => normalizeDoc(d))
      })
      .catch(() => alert('导入失败：文件格式不正确'))
  }

  // 字对详情
  const selInfo = (() => {
    if (!sel || sel.a >= doc.text.length) return null
    const a = doc.text[sel.a]
    if (sel.b !== sel.a + 1 || sel.b >= doc.text.length) return { kind: 'single' as const, a }
    const b = doc.text[sel.b]
    const r = resolveKern(eff, a, b)
    return { kind: 'pair' as const, a, b, kern: r.value, source: describeSource(r.source) }
  })()

  const affectedByConflict = (side: 'left' | 'right', char: string) => {
    const out: string[] = []
    for (let k = 0; k < doc.text.length - 1; k++) {
      const x = doc.text[k]
      const y = doc.text[k + 1]
      if (x === ' ' || y === ' ') continue
      if ((side === 'left' && x === char) || (side === 'right' && y === char))
        out.push(`…${doc.text.slice(Math.max(0, k - 2), k + 3)}…`)
    }
    return out
  }

  return (
    <div className="app">
      <header>
        <h1>字距校样台</h1>
        <span className="spacer" />
        <button onClick={undo} disabled={!past.length}>
          撤销
        </button>
        <button onClick={redo} disabled={!future.length}>
          重做
        </button>
        <button onClick={exportJson}>导出 JSON</button>
        <label className="btn">
          导入 JSON
          <input
            type="file"
            accept="application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) importJson(f)
              e.target.value = ''
            }}
          />
        </label>
      </header>

      <div className="cols">
        <div className="left">
          <div className="panel">
            <h3>校样文本</h3>
            <textarea
              rows={3}
              value={doc.text}
              onChange={(e) => setText(e.target.value)}
              placeholder="输入校样短句（自动转大写）"
            />
            <div className="row">
              <button onClick={() => setText(SAMPLE_WORDS)}>内置短词</button>
              <button onClick={() => setText(SAMPLE_TIGHT)}>非常挤的字对</button>
            </div>
          </div>

          {conflicts.length > 0 && (
            <div className="panel conflict">
              <h3>组关系未解决</h3>
              <div className="hint">
                同一字母被同侧多个组收下。最终校样暂时沿用最近一次可用结果，下面的改动不会进入校样。
              </div>
              <ul>
                {conflicts.map((c, i) => {
                  const groups = (
                    c.side === 'left' ? active.rules.leftGroups : active.rules.rightGroups
                  )
                    .filter((g) => c.groupIds.includes(g.id))
                    .map((g) => g.name)
                    .join('、')
                  const affected = affectedByConflict(c.side, c.char)
                  return (
                    <li key={i}>
                      {c.side === 'left' ? '前字' : '后字'}侧「{c.char}」同时属于：{groups}。
                      受影响样句：
                      {affected.length ? affected.slice(0, 4).join('；') : '（当前文本未出现）'}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          <FontEditor font={doc.font} onChange={(font) => update((d) => ({ ...d, font }))} />
          <GroupEditor rules={active.rules} onChange={(rules) => update((d) => setActiveRules(d, rules))} />
          <RulesEditor rules={active.rules} onChange={(rules) => update((d) => setActiveRules(d, rules))} />
          <TrialPanel
            rules={active.rules}
            text={doc.text}
            disabled={conflicts.length > 0}
            onHighlight={setMarks}
            onLocate={(i) => setSel({ a: i, b: i + 1 })}
            onApply={applyTrial}
          />
          <VersionPanel
            doc={doc}
            onSwitch={(v) => {
              setDoc({ ...doc, activeVersion: v })
              setMarks(new Map())
            }}
            onCopyGroup={(id) => copyRule('group', id)}
            onCopyPair={(id) => copyRule('pair', id)}
          />
        </div>

        <div className="right">
          <ProofView
            label="默认字距"
            text={doc.text}
            font={doc.font}
            rs={null}
            selection={sel}
          />
          <ProofView
            label={conflicts.length ? '调整后（沿用最近一次可用结果）' : '调整后'}
            text={doc.text}
            font={doc.font}
            rs={eff}
            selection={sel}
            onGlyphClick={onGlyphClick}
            marks={marks}
          />

          <div className="panel">
            <h3>字对详情</h3>
            {!selInfo && <div className="hint">在「调整后」校样里点一个字母，再点它旁边的字母。</div>}
            {selInfo?.kind === 'single' && (
              <div>
                「{selInfo.a === ' ' ? '␣' : selInfo.a}」字宽 {advanceOf(doc.font, selInfo.a)}
                <div className="hint">再点一个相邻字母组成字对</div>
              </div>
            )}
            {selInfo?.kind === 'pair' &&
              (selInfo.a === ' ' || selInfo.b === ' ' ? (
                <div className="hint">空格不参与字距。</div>
              ) : (
                <div>
                  <div>
                    左字「{selInfo.a}」字宽 {advanceOf(doc.font, selInfo.a)} ｜ 右字「{selInfo.b}
                    」字宽 {advanceOf(doc.font, selInfo.b)}
                  </div>
                  <div>
                    实际位移：<strong>{selInfo.kern}</strong>（
                    {selInfo.kern < 0 ? '负值，靠拢' : selInfo.kern > 0 ? '正值，拉远' : '不动'}
                    ；默认字距下为 0）
                  </div>
                  <div>规则来源：{selInfo.source}</div>
                </div>
              ))}
          </div>

          <NarrowFrame text={doc.text} font={doc.font} rs={eff} />
        </div>
      </div>
    </div>
  )
}
