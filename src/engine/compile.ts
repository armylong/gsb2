import type {
  CompiledPattern,
  CompiledReplacement,
  ReplacementToken,
  RuleError,
} from './types'

/** 引擎定义的三个通配符；勾选“通配符按普通字符查找”时整体转义 */
export const WILDCARDS: Record<string, string> = {
  '?': '任意一个字符（.）',
  '*': '任意长度片段（含空，.*）',
  '+': '至少一个字符的片段（.+）',
}

const WILDCARD_CHARS = Object.keys(WILDCARDS)

/** 完整的正则元字符集合（三个通配符在转义/字面模式下同样按元字符转义） */
const REGEX_ESCAPE = new Set('\\^$.|?*+()[]{}')

/** 把用户写的查找模式编译成 sticky 正则；[] 内为捕获分组 */
export function compilePattern(pattern: string, literalsOnly: boolean): CompiledPattern | RuleError {
  if (pattern.length === 0) {
    return { message: '查找内容不能为空', index: -1 }
  }

  let out = ''
  let groupCount = 0
  let depth = 0
  let groupOpenAt = -1

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]

    if (ch === '\\') {
      const next = pattern[i + 1]
      if (next === undefined) {
        return { message: '反斜杠“\\”后面缺少要转义的字符', index: i }
      }
      // 反斜杠一律按字面转义处理：\? \* \+ \[ \] \\ 等都能查普通字符
      out += escapeRegex(next)
      i++
      continue
    }

    if (ch === '[') {
      if (depth > 0) {
        return { message: '捕获分组不能嵌套，请先闭合前面的 “[”', index: i }
      }
      depth = 1
      groupOpenAt = i
      groupCount++
      out += '('
      continue
    }

    if (ch === ']') {
      if (depth === 0) {
        return { message: '缺少与 “]” 配对的 “[”', index: i }
      }
      depth = 0
      out += ')'
      continue
    }

    if (depth === 1 && WILDCARD_CHARS.includes(ch)) {
      // 分组内的通配符照常生效，例如 [*]
      out += wildcardToRegex(ch)
      continue
    }

    if (!literalsOnly && WILDCARD_CHARS.includes(ch)) {
      out += wildcardToRegex(ch)
      continue
    }

    out += escapeRegex(ch)
  }

  if (depth > 0) {
    return { message: '捕获分组缺少闭合的 “]”', index: groupOpenAt }
  }

  try {
    return {
      source: pattern,
      groupCount,
      regex: new RegExp(out, 'yd'),
    }
  } catch (e) {
    return { message: `模式无法编译：${(e as Error).message}`, index: -1 }
  }
}

function wildcardToRegex(ch: string): string {
  if (ch === '?') return '.'
  if (ch === '*') return '.*'
  return '.+'
}

function escapeRegex(ch: string): string {
  if (REGEX_ESCAPE.has(ch)) return '\\' + ch
  return ch
}

/**
 * 解析替换文案：
 *  $0 整段命中，$1..$n 引用分组，$$ 表示一个普通 $，其余 $ 原样保留并给出提示位置。
 */
export function compileReplacement(text: string, groupCount: number): CompiledReplacement | RuleError {
  const tokens: ReplacementToken[] = []
  let buffer = ''
  const flush = () => {
    if (buffer) {
      tokens.push({ kind: 'literal', value: buffer, index: -1, length: buffer.length })
      buffer = ''
    }
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch !== '$') {
      buffer += ch
      continue
    }
    const next = text[i + 1]
    if (next === '$') {
      flush()
      tokens.push({ kind: 'literal', value: '$', index: i, length: 2 })
      i++
      continue
    }
    if (next !== undefined && /[0-9]/.test(next)) {
      // 读取完整数字（支持 $10 这种多位数；本工具分组一般个位数）
      let j = i + 1
      let num = ''
      while (j < text.length && /[0-9]/.test(text[j])) {
        num += text[j]
        j++
      }
      const g = Number(num)
      if (g > groupCount) {
        return {
          message: `替换文案引用了 $${g}，但查找模式里只有 ${groupCount} 个捕获分组（$0 表示整段命中）`,
          index: i,
        }
      }
      flush()
      tokens.push({ kind: 'group', value: '$' + num, group: g, index: i, length: j - i })
      i = j - 1
      continue
    }
    // 孤立的 $：当普通字符，但标记位置供界面提示
    flush()
    tokens.push({ kind: 'literal', value: '$', index: i, length: 1 })
  }
  flush()
  return { tokens }
}
