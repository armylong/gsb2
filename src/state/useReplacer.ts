import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { compilePattern, compileReplacement } from '../engine/compile'
import { scanLabel, applySelected, type CompiledRule } from '../engine/scan'
import type { Match, RuleError } from '../engine/types'
import { isRuleError } from '../engine/types'
import { loadData, saveData, clearData } from './storage'
import { defaultData, uid } from './defaults'
import type { AppData, HistoryEntry, Label, Rule, AppliedSpanRecord } from './types'

export interface RuleStatus {
  findError: RuleError | null
  replaceError: RuleError | null
  compiled: CompiledRule | null
}

export interface LabelMatch {
  label: Label
  matches: Match[]
}

export interface JumpTarget {
  ruleId?: string
  labelId?: string
  matchId?: string
  nonce: number
}

export function useReplacer() {
  const initial = useMemo(loadData, [])
  const [data, setData] = useState<AppData>(initial.data)
  const [storageSource] = useState(initial.source)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [jump, setJump] = useState<JumpTarget | null>(null)
  const [activeLabelId, setActiveLabelId] = useState<string>(initial.data.labels[0]?.id ?? '')

  // ---- 规则编译（保留每条规则的错误与位置） ----
  const ruleStatuses = useMemo<Record<string, RuleStatus>>(() => {
    const map: Record<string, RuleStatus> = {}
    data.rules.forEach((rule, order) => {
      const pattern = compilePattern(rule.find, rule.literalsOnly)
      if (isRuleError(pattern)) {
        map[rule.id] = { findError: pattern, replaceError: null, compiled: null }
        return
      }
      const replacement = compileReplacement(rule.replace, pattern.groupCount)
      if (isRuleError(replacement)) {
        map[rule.id] = { findError: null, replaceError: replacement, compiled: null }
        return
      }
      map[rule.id] = {
        findError: null,
        replaceError: null,
        compiled: rule.enabled
          ? { id: rule.id, name: rule.name, order, pattern, replacement }
          : null,
      }
    })
    return map
  }, [data.rules])

  const compiledRules = useMemo(
    () =>
      data.rules
        .map((r) => ruleStatuses[r.id]?.compiled)
        .filter((r): r is CompiledRule => r !== null)
        .sort((a, b) => a.order - b.order),
    [data.rules, ruleStatuses],
  )

  // ---- 逐展签扫描 ----
  const labelMatches = useMemo<LabelMatch[]>(
    () =>
      data.labels.map((label) => ({
        label,
        matches: scanLabel(label.id, label.body, compiledRules),
      })),
    [data.labels, compiledRules],
  )

  const validIds = useMemo(() => {
    const s = new Set<string>()
    for (const lm of labelMatches) {
      for (const m of lm.matches) {
        if (!m.blocked) s.add(m.stableId)
      }
    }
    return s
  }, [labelMatches])

  // ---- 原稿或规则变化后，废掉失效勾选，未变命中保留 ----
  useEffect(() => {
    setSelection((prev) => {
      const next = new Set<string>()
      for (const id of prev) {
        if (validIds.has(id)) next.add(id)
      }
      return next.size === prev.size ? prev : next
    })
  }, [validIds])

  // ---- 自动保存（防抖） ----
  const saveTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveData(data)
      setSavedAt(Date.now())
    }, 400)
    return () => window.clearTimeout(saveTimer.current)
  }, [data])

  const toggleSelect = useCallback((id: string) => {
    setSelection((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const setSelectionFor = useCallback(
    (ids: string[], on: boolean) => {
      setSelection((prev) => {
        const next = new Set(prev)
        for (const id of ids) {
          if (on) next.add(id)
          else next.delete(id)
        }
        return next
      })
    },
    [],
  )

  const selectAll = useCallback(() => {
    setSelection(new Set(validIds))
  }, [validIds])

  const clearSelection = useCallback(() => setSelection(new Set()), [])

  // ---- 应用勾选：逐展签生成历史，整批可一次撤销 ----
  const apply = useCallback(() => {
    const selected = new Set(selection)
    if (selected.size === 0) return
    const newHistory: HistoryEntry[] = []
    const newLabels = data.labels.map((label) => {
      const lm = labelMatches.find((x) => x.label.id === label.id)
      if (!lm) return label
      const chosen = lm.matches.filter((m) => !m.blocked && selected.has(m.stableId))
      if (chosen.length === 0) return label
      const after = applySelected(label.body, lm.matches, selected)
      const spans: AppliedSpanRecord[] = chosen
        .slice()
        .sort((a, b) => a.start - b.start)
        .map((m) => ({
          matchId: m.stableId,
          ruleId: m.ruleId,
          start: m.start,
          end: m.end,
          oldText: m.text,
          newText: m.replacement,
          zeroLength: m.zeroLength,
        }))
      newHistory.push({
        id: uid('hist'),
        timestamp: Date.now(),
        labelId: label.id,
        labelTitle: label.title,
        before: label.body,
        after,
        spans,
        restoredSelection: chosen.map((m) => m.stableId),
      })
      return { ...label, body: after }
    })

    if (newHistory.length === 0) return
    setData((d) => ({
      ...d,
      labels: newLabels,
      history: [...newHistory.reverse(), ...d.history],
    }))
    // 应用后旧勾选全部清空：命中范围已变，等重新扫描后重新决定
    setSelection(new Set())
  }, [selection, data.labels, labelMatches])

  // ---- 撤销：整批恢复原稿，并恢复当时的勾选（已失效的由 prune 效应自动清掉） ----
  const undo = useCallback((entryId: string) => {
    const entry = data.history.find((h) => h.id === entryId)
    if (!entry) return
    setData((d) => ({
      ...d,
      labels: d.labels.map((l) => (l.id === entry.labelId ? { ...l, body: entry.before } : l)),
      history: d.history.filter((h) => h.id !== entryId),
    }))
    setSelection((prev) => {
      const next = new Set(prev)
      for (const id of entry.restoredSelection) next.add(id)
      return next
    })
  }, [data.history])

  const jumpTo = useCallback((target: Omit<JumpTarget, 'nonce'>) => {
    setJump({ ...target, nonce: Date.now() })
  }, [])

  // ---- 规则与展签的增删改、排序 ----
  const updateRule = useCallback((id: string, patch: Partial<Rule>) => {
    setData((d) => ({
      ...d,
      rules: d.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }))
  }, [])

  const addRule = useCallback(() => {
    const rule: Rule = {
      id: uid('rule'),
      name: '新规则',
      find: '',
      replace: '',
      literalsOnly: false,
      enabled: true,
    }
    setData((d) => ({ ...d, rules: [...d.rules, rule] }))
    return rule.id
  }, [])

  const removeRule = useCallback((id: string) => {
    setData((d) => ({ ...d, rules: d.rules.filter((r) => r.id !== id) }))
  }, [])

  const moveRule = useCallback((id: string, delta: -1 | 1) => {
    setData((d) => {
      const idx = d.rules.findIndex((r) => r.id === id)
      const target = idx + delta
      if (idx < 0 || target < 0 || target >= d.rules.length) return d
      const rules = d.rules.slice()
      const [item] = rules.splice(idx, 1)
      rules.splice(target, 0, item)
      return { ...d, rules }
    })
  }, [])

  const updateLabel = useCallback((id: string, patch: Partial<Label>) => {
    setData((d) => ({
      ...d,
      labels: d.labels.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }))
  }, [])

  const addLabel = useCallback(() => {
    const label: Label = { id: uid('label'), title: '新展签', body: '' }
    setData((d) => ({ ...d, labels: [...d.labels, label] }))
    setActiveLabelId(label.id)
    return label.id
  }, [])

  const removeLabel = useCallback((id: string) => {
    setData((d) => ({ ...d, labels: d.labels.filter((l) => l.id !== id) }))
  }, [])

  const resetAll = useCallback(() => {
    clearData()
    const fresh = defaultData()
    setData(fresh)
    setSelection(new Set())
    setActiveLabelId(fresh.labels[0]?.id ?? '')
  }, [])

  const selectedCount = selection.size
  const totalHitCount = useMemo(
    () => labelMatches.reduce((sum, lm) => sum + lm.matches.filter((m) => !m.blocked).length, 0),
    [labelMatches],
  )

  return {
    data,
    storageSource,
    savedAt,
    ruleStatuses,
    labelMatches,
    selection,
    selectedCount,
    totalHitCount,
    validIds,
    jump,
    activeLabelId,
    setActiveLabelId,
    toggleSelect,
    setSelectionFor,
    selectAll,
    clearSelection,
    apply,
    undo,
    jumpTo,
    updateRule,
    addRule,
    removeRule,
    moveRule,
    updateLabel,
    addLabel,
    removeLabel,
    resetAll,
  }
}
