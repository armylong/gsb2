import type { DiffSegment } from './types'

type Token = { text: string; word: boolean }

/**
 * 把文本拆成“词/字”级 token：英文按单词，中文按单字（含标点作为独立 token）。
 * 这样 diff 对中英混排段落都能给出可读的高亮。
 */
function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let cursor = 0
  while (cursor < text.length) {
    const char = text[cursor]
    if (/\s/.test(char)) {
      let end = cursor + 1
      while (end < text.length && /\s/.test(text[end])) end += 1
      tokens.push({ text: text.slice(cursor, end), word: false })
      cursor = end
      continue
    }
    if (/[A-Za-z0-9_]/.test(char)) {
      let end = cursor + 1
      while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) end += 1
      tokens.push({ text: text.slice(cursor, end), word: true })
      cursor = end
      continue
    }
    tokens.push({ text: char, word: false })
    cursor += 1
  }
  return tokens
}

function tokenKey(token: Token): string {
  return token.word ? token.text.toLowerCase() : token.text
}

/** 基于最长公共子序列的 token 级 diff。 */
export function diffSegments(before: string, after: string): DiffSegment[] {
  const a = tokenize(before)
  const b = tokenize(after)
  const n = a.length
  const m = b.length
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] =
        tokenKey(a[i]) === tokenKey(b[j])
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }

  const raw: DiffSegment[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (tokenKey(a[i]) === tokenKey(b[j])) {
      raw.push({ type: 'same', text: a[i].text })
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      raw.push({ type: 'del', text: a[i].text })
      i += 1
    } else {
      raw.push({ type: 'ins', text: b[j].text })
      j += 1
    }
  }
  while (i < n) {
    raw.push({ type: 'del', text: a[i].text })
    i += 1
  }
  while (j < m) {
    raw.push({ type: 'ins', text: b[j].text })
    j += 1
  }

  const merged: DiffSegment[] = []
  raw.forEach((segment) => {
    const last = merged[merged.length - 1]
    if (last && last.type === segment.type) {
      last.text += segment.text
    } else {
      merged.push({ ...segment })
    }
  })
  return merged
}

export function diffStats(segments: DiffSegment[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  segments.forEach((segment) => {
    if (segment.type === 'ins') added += segment.text.length
    if (segment.type === 'del') removed += segment.text.length
  })
  return { added, removed }
}
