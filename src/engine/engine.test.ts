import { describe, expect, it } from 'vitest'
import { compilePattern, compileReplacement, WILDCARDS } from './compile'
import { scanOne, scanLabel, applySelected, buildReplacement, type CompiledRule } from './scan'
import { replaySegments, lcsDiff, type AppliedSpan } from './diff'

function rule(
  id: string,
  order: number,
  pattern: string,
  replacement: string,
  literalsOnly = false,
): CompiledRule {
  const p = compilePattern(pattern, literalsOnly)
  const r = compileReplacement(replacement, 'groupCount' in p ? p.groupCount : 0)
  if ('message' in p) throw new Error(p.message)
  if ('message' in r) throw new Error(r.message)
  return { id, name: id, pattern: p, replacement: r, order }
}

describe('compilePattern — 普通文字与三种通配', () => {
  it('普通文字逐字转义正则元字符', () => {
    const p = compilePattern('a.b(c)', false)
    expect('regex' in p && p.regex.source).toBe('a\\.b\\(c\\)')
  })

  it('? 任意一个字符、* 任意长度、+ 至少一个字符', () => {
    expect(compilePattern('a?c', false)).toMatchObject({ regex: { source: 'a.c' } })
    expect(compilePattern('a*c', false)).toMatchObject({ regex: { source: 'a.*c' } })
    expect(compilePattern('a+c', false)).toMatchObject({ regex: { source: 'a.+c' } })
  })

  it('通配符可按普通字符查找：反斜杠转义 与 整体字面模式', () => {
    const escaped = compilePattern('a\\*b', false)
    expect('regex' in escaped && escaped.regex.source).toBe('a\\*b')
    const literal = compilePattern('a?*+', true)
    expect('regex' in literal && literal.regex.source).toBe('a\\?\\*\\+')
  })

  it('[] 形成捕获分组并计数', () => {
    const p = compilePattern('旧称[*]呼', false)
    expect(p).toMatchObject({ groupCount: 1, regex: { source: '旧称(.*)呼' } })
  })

  it('空模式报错', () => {
    expect(compilePattern('', false)).toEqual({ message: expect.any(String), index: -1 })
  })

  it('错误规则给出字符位置：未闭合 [、多余 ]、嵌套 [、行尾反斜杠', () => {
    expect(compilePattern('a[', false)).toMatchObject({ index: 1 })
    expect(compilePattern('a]', false)).toMatchObject({ index: 1 })
    expect(compilePattern('[[a]', false)).toMatchObject({ index: 1 })
    expect(compilePattern('a\\', false)).toMatchObject({ index: 1 })
  })

  it('通配符表包含且仅包含三个符号', () => {
    expect(Object.keys(WILDCARDS).sort()).toEqual(['*', '+', '?'])
  })
})

describe('compileReplacement — 分组引用', () => {
  it('$0 整段、$n 分组、$$ 普通美元符', () => {
    const r = compileReplacement('[$1]-$0-$$', 1)
    expect('tokens' in r && r.tokens).toEqual([
      { kind: 'literal', value: '[', index: -1, length: 1 },
      { kind: 'group', value: '$1', group: 1, index: 1, length: 2 },
      { kind: 'literal', value: ']-', index: -1, length: 2 },
      { kind: 'group', value: '$0', group: 0, index: 5, length: 2 },
      { kind: 'literal', value: '-', index: -1, length: 1 },
      { kind: 'literal', value: '$', index: 8, length: 2 },
    ])
  })

  it('引用不存在的分组时报错并定位 $ 的位置', () => {
    expect(compileReplacement('$2', 1)).toMatchObject({ index: 0 })
  })

  it('代入实际捕获内容，未参与的分组按空串处理', () => {
    const p = compilePattern('旧[*]呼', false)
    const r = compileReplacement('新$1呼', 1)
    if (!('regex' in p) || !('tokens' in r)) throw new Error('compile failed')
    const [m] = scanOne('旧称呼', {
      id: 'r',
      name: 'r',
      order: 0,
      pattern: p,
      replacement: r,
    })
    expect(m.groups[0]).toMatchObject({ text: '称', start: 1, end: 2 })
    expect(buildReplacement(m, r)).toBe('新称呼')
  })
})

describe('scanOne — 命中、空命中与终止性', () => {
  it('找出全部命中并给出范围与分组', () => {
    const r = rule('r', 0, '旧称呼：?', '$0')
    const ms = scanOne('旧称呼：先生，旧称呼：女士', r)
    expect(ms.map((m) => [m.start, m.end, m.text])).toEqual([
      [0, 5, '旧称呼：先'],
      [7, 12, '旧称呼：女'],
    ])
  })

  it('* 允许空片段：.* 在串尾产生空命中，扫描仍终止且每点只扫一次', () => {
    const r = rule('r', 0, '*', '$0')
    const ms = scanOne('ab', r)
    expect(ms).toHaveLength(2)
    expect(ms[0]).toMatchObject({ start: 0, end: 2, zeroLength: false })
    expect(ms[1]).toMatchObject({ start: 2, end: 2, zeroLength: true })
  })

  it('+ 不匹配空串，空文本不产生命中', () => {
    const r = rule('r', 0, '+', '$0')
    expect(scanOne('', r)).toEqual([])
  })

  it('转义后的通配符只匹配字面符号', () => {
    const r = rule('r', 0, 'a\\*b', '$0')
    expect(scanOne('a*b', r)).toHaveLength(1)
    expect(scanOne('axb', r)).toHaveLength(0)
  })

  it('字面模式把通配符当普通字符，无命中时返回空数组', () => {
    const r = rule('r', 0, '100%', '$0', true)
    expect(scanOne('达到 100% 了', r)).toHaveLength(1)
    expect(scanOne('达到 1000 了', r)).toHaveLength(0)
  })
})

describe('scanLabel — 固定顺序与重叠消解', () => {
  it('同起点长片段优先，短命中标记 blocked 并记录压住它的规则', () => {
    const long = rule('long', 1, 'abc', 'X')
    const short = rule('short', 0, 'ab', 'Y')
    const ms = scanLabel('L1', 'xabc', [short, long])
    const accepted = ms.filter((m) => !m.blocked)
    expect(accepted).toHaveLength(1)
    expect(accepted[0]).toMatchObject({ ruleId: 'long', start: 1, end: 4 })
    expect(ms.find((m) => m.ruleId === 'short')).toMatchObject({
      blocked: true,
      blockedByRuleId: 'long',
    })
  })

  it('同跨度时规则列表次序靠前者赢', () => {
    const r1 = rule('r1', 0, 'ab', '一')
    const r2 = rule('r2', 1, 'ab', '二')
    const ms = scanLabel('L1', 'ab', [r1, r2])
    expect(ms.find((m) => m.ruleId === 'r1')?.blocked).toBe(false)
    expect(ms.find((m) => m.ruleId === 'r2')?.blocked).toBe(true)
  })

  it('相邻不重叠的命中都保留，应用时各换一次', () => {
    const r = rule('r', 0, 'ab', 'AB')
    const ms = scanLabel('L1', 'abab', [r])
    expect(ms.every((m) => !m.blocked)).toBe(true)
    const out = applySelected('abab', ms, new Set(ms.map((m) => m.stableId)))
    expect(out).toBe('ABAB')
  })

  it('空命中与普通命中同区域时长片段赢；边界空命中与 JS 正则语义一致', () => {
    const star = rule('star', 0, '*', '【$0】')
    const q = rule('q', 1, '?', '?')
    const ms = scanLabel('L1', 'ab', [star, q])
    // 起点 0 的区域里 [0,2] 长片段胜出，两个单字命中被压住
    const nonEmpty = ms.filter((m) => !m.blocked && !m.zeroLength)
    expect(nonEmpty.map((m) => [m.start, m.end])).toEqual([[0, 2]])
    expect(ms.find((m) => m.ruleId === 'q')?.blocked).toBe(true)
    // 串尾空命中位于已接受区间之外，按 JS replace 语义保留；'ab' 区域只被换一次
    const out = applySelected('ab', ms, new Set(ms.map((m) => m.stableId)))
    expect(out).toBe('【ab】【】')
    expect(out.split('【ab】')).toHaveLength(2)
  })

  it('被压住的命中即使勾选也不会被应用', () => {
    const long = rule('long', 1, 'abc', 'X')
    const short = rule('short', 0, 'ab', 'Y')
    const ms = scanLabel('L1', 'abc', [short, long])
    const out = applySelected('abc', ms, new Set(ms.map((m) => m.stableId)))
    expect(out).toBe('X')
  })
})

describe('命中 stableId 稳定性 — 手动改稿后保留未受影响的勾选', () => {
  it('原稿未变时重算得到相同 stableId', () => {
    const r = rule('r', 0, '先生', '老师')
    const first = scanLabel('L1', '张先生和李先生', [r]).map((m) => m.stableId)
    const second = scanLabel('L1', '张先生和李先生', [r]).map((m) => m.stableId)
    expect(second).toEqual(first)
  })

  it('在命中之后追加文字，原有命中的 stableId 不变、范围也不变', () => {
    const r = rule('r', 0, '先生', '老师')
    const before = scanLabel('L1', '张先生', [r])
    const after = scanLabel('L1', '张先生（已核对）', [r])
    expect(after[0].stableId).toBe(before[0].stableId)
    expect(after[0].start).toBe(1)
  })

  it('命中前插入文字导致位置平移，内容未变故 stableId 保留（无需重新勾选）', () => {
    const r = rule('r', 0, '先生', '老师')
    const before = scanLabel('L1', '张先生', [r])
    const after = scanLabel('L1', '张（馆长）先生', [r])
    expect(after).toHaveLength(1)
    expect(after[0].stableId).toBe(before[0].stableId)
    expect(after[0].start).toBe(5)
  })

  it('前面新增一个同规则命中，靠后的旧命中 stableId 仍保留（与扫描序号无关）', () => {
    const r = rule('r', 0, '先生', '老师')
    const before = scanLabel('L1', '张先生', [r])
    const after = scanLabel('L1', '李先生与张先生', [r])
    expect(after).toHaveLength(2)
    const kept = after.find((m) => m.text === '先生' && m.start === 5)
    expect(kept?.stableId).toBe(before[0].stableId)
  })

  it('命中所在文字被改写导致内容变化时，旧 stableId 不再出现（勾选随之失效）', () => {
    const r = rule('r', 0, '先生', '老师')
    const before = scanLabel('L1', '张先生', [r])
    const after = scanLabel('L1', '张女士', [r])
    const ids = new Set(after.map((m) => m.stableId))
    expect(ids.has(before[0].stableId)).toBe(false)
  })

  it('同展签内内容与代入完全相同的多处命中共享 stableId，勾选会一并选中', () => {
    const r = rule('r', 0, '先生', '老师')
    const ms = scanLabel('L1', '先生与先生', [r])
    expect(ms).toHaveLength(2)
    expect(ms[0].stableId).toBe(ms[1].stableId)
    expect(ms[0].id).not.toBe(ms[1].id) // 渲染 id 仍唯一
  })
})

describe('差异回放与 LCS', () => {
  it('replaySegments 切出 same/change 并携带规则与跳转信息', () => {
    const spans: AppliedSpan[] = [
      {
        matchId: 'r::L1::0',
        ruleId: 'r',
        labelId: 'L1',
        start: 1,
        end: 3,
        oldText: '先生',
        newText: '老师',
        zeroLength: false,
      },
    ]
    const segs = replaySegments('张先生好', spans)
    expect(segs.map((s) => s.kind)).toEqual(['same', 'change', 'same'])
    expect(segs[1]).toMatchObject({ ruleId: 'r', matchId: 'r::L1::0' })
  })

  it('lcsDiff 统计增删字数', () => {
    const { stat } = lcsDiff('张先生好', '张老师好')
    expect(stat).toEqual({ added: 2, removed: 2 })
    expect(lcsDiff('一样', '一样').stat).toEqual({ added: 0, removed: 0 })
  })
})
