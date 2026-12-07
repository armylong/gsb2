import type { CellValue, EvalResult, ExprNode, Ref, Sheet } from './types'
import { addrName } from './address'
import { expandRange, parseFormula } from './parser'

export const EMPTY_CELL: CellValue = { kind: 'empty', raw: '' }

export interface CycleInfo {
  id: number
  members: string[]
  /** 闭环走向，例如 ['H2', 'I2', 'H2'] */
  path: string[]
}

export interface EvalReport {
  cycles: CycleInfo[]
  evaluated: number
}

/** 把一格原始文本转成单元格状态（不解析依赖） */
export function parseCellRaw(raw: string): CellValue {
  const text = raw.trim()
  if (text === '') return { kind: 'empty', raw: '' }
  if (!text.startsWith('=')) {
    const n = Number(text)
    if (Number.isFinite(n)) return { kind: 'number', raw: text, value: n }
    return { kind: 'text', raw: text }
  }
  const res = parseFormula(raw)
  if (!res.ok) return { kind: 'formula', raw, parseError: res.error }
  return { kind: 'formula', raw, ast: res.ast }
}

/**
 * 重新计算整张表（原地写回 ast / value / evalError / cycleId）。
 * 用颜色标记的深度优先搜索，遇到回边即记录环。
 */
export function recompute(sheet: Sheet): EvalReport {
  for (const [k, cell] of sheet) {
    const next = parseCellRaw(cell.raw)
    sheet.set(k, next)
  }

  const color = new Map<string, 1 | 2>()
  const memo = new Map<string, EvalResult>()
  const stack: string[] = []
  const stackPos = new Map<string, number>()
  const cycleList: { members: string[]; path: string[] }[] = []

  function recordCycle(from: string): void {
    const pos = stackPos.get(from)
    if (pos === undefined) return
    const members = stack.slice(pos)
    const path = members.concat(from)
    const same = cycleList.find(
      (c) => c.members.length === members.length && c.members.every((m) => members.includes(m)),
    )
    if (same) {
      if (!same.path.includes(path.join('>'))) same.path = path
      return
    }
    cycleList.push({ members: members.slice(), path })
  }

  function visit(key: string): EvalResult {
    const cell = sheet.get(key)
    if (!cell) return { ok: true, value: 0 }
    if (cell.kind === 'number') return { ok: true, value: cell.value ?? 0 }
    if (cell.kind === 'text') return { ok: false, error: `引用的是文字格「${cell.raw}」` }
    if (cell.parseError) return { ok: false, error: cell.parseError }
    if (!cell.ast) return { ok: true, value: 0 }
    const c = color.get(key)
    if (c === 2) return memo.get(key) ?? { ok: true, value: 0 }
    if (c === 1) {
      recordCycle(key)
      return { ok: false, error: 'CYCLE' }
    }
    color.set(key, 1)
    stackPos.set(key, stack.length)
    stack.push(key)
    const result = evalNode(cell.ast)
    stack.pop()
    stackPos.delete(key)
    color.set(key, 2)
    memo.set(key, result)
    return result
  }

  function sumRefs(refs: Ref[]): EvalResult {
    let total = 0
    for (const ref of refs) {
      const addrs = ref.kind === 'cell' ? [ref.addr] : expandRange(ref)
      for (const a of addrs) {
        const r = visit(addrName(a))
        if (!r.ok) return r
        total += r.value
      }
    }
    return { ok: true, value: total }
  }

  function evalNode(node: ExprNode): EvalResult {
    switch (node.kind) {
      case 'num':
        return { ok: true, value: node.value }
      case 'ref':
        return sumRefs([node.ref])
      case 'unary': {
        const inner = evalNode(node.operand)
        return inner.ok ? { ok: true, value: -inner.value } : inner
      }
      case 'binary': {
        const l = evalNode(node.left)
        if (!l.ok) return l
        const r = evalNode(node.right)
        if (!r.ok) return r
        switch (node.op) {
          case '+':
            return { ok: true, value: l.value + r.value }
          case '-':
            return { ok: true, value: l.value - r.value }
          case '*':
            return { ok: true, value: l.value * r.value }
          case '/':
            return r.value === 0
              ? { ok: false, error: '除数为 0' }
              : { ok: true, value: l.value / r.value }
        }
        break
      }
      case 'call': {
        let total = 0
        for (const arg of node.args) {
          if (arg.kind === 'ref') {
            const r = sumRefs([arg.ref])
            if (!r.ok) return r
            total += r.value
          } else {
            const r = evalNode(arg)
            if (!r.ok) return r
            total += r.value
          }
        }
        return { ok: true, value: total }
      }
    }
  }

  for (const k of [...sheet.keys()]) visit(k)

  const cycleIdByCell = new Map<string, number>()
  const cycles: CycleInfo[] = []
  cycleList.forEach((c, i) => {
    const id = i + 1
    for (const m of c.members) cycleIdByCell.set(m, id)
    cycles.push({ id, members: c.members.slice(), path: c.path.slice() })
  })

  for (const [k, cell] of sheet) {
    if (cell.kind !== 'formula') {
      cell.value = cell.kind === 'number' ? cell.value : undefined
      cell.cycleId = undefined
      cell.evalError = undefined
      cell.blockedByCycle = undefined
      continue
    }
    if (cell.parseError) {
      cell.value = undefined
      cell.evalError = undefined
      cell.cycleId = undefined
      cell.blockedByCycle = undefined
      continue
    }
    const id = cycleIdByCell.get(k)
    const res = memo.get(k)
    cell.cycleId = id
    if (id !== undefined) {
      cell.value = undefined
      cell.evalError = undefined
      cell.blockedByCycle = undefined
      continue
    }
    if (res && !res.ok && res.error === 'CYCLE') {
      cell.value = undefined
      cell.evalError = undefined
      cell.blockedByCycle = true
      continue
    }
    cell.blockedByCycle = undefined
    if (res && !res.ok) {
      cell.value = undefined
      cell.evalError = res.error
    } else if (res) {
      cell.value = res.value
      cell.evalError = undefined
    } else {
      cell.value = undefined
      cell.evalError = undefined
    }
  }

  return { cycles, evaluated: memo.size }
}


