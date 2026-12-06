// 跨栏复制时把校样还原成原文：
// - 行尾临时软连字符（soft）去掉、两半直接相接，中间不补空格；
// - 原文自带的硬连字符（hard）保留，两半之间也不补空格；
// - 普通折行处补回一个空格；段落之间恢复为空行分隔。

import type { Fragment, LayoutLine } from './types'

/** 单行还原：去掉行尾临时软连字符的 '-'，并剥掉行首空格（折行后由 join 规则决定） */
export function lineToSource(line: LayoutLine): string {
  let s = ''
  let atLineStart = true
  for (const f of line.fragments) {
    if (atLineStart && f.text === ' ') continue
    atLineStart = false
    if (f.hyphen === 'soft') {
      s += f.text.slice(0, -1)
    } else {
      s += f.text
    }
  }
  return s
}

function endsWithHyphen(line: LayoutLine): boolean {
  const last = line.fragments[line.fragments.length - 1]
  return !!last && last.hyphen !== 'none'
}

/** 由若干连续行重建原文文本 */
export function linesToSource(lines: LayoutLine[]): string {
  if (lines.length === 0) return ''
  let out = lineToSource(lines[0])
  let prevParagraph = lines[0].paragraph

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (line.paragraph !== prevParagraph) {
      out = out.replace(/\s+$/, '') + '\n\n'
      prevParagraph = line.paragraph
    } else if (!endsWithHyphen(lines[i - 1])) {
      out += ' '
    }
    out += lineToSource(line)
  }
  return out.replace(/[ \t]+\n/g, '\n').trim()
}

/** 给定选中的源文偏移区间，找到覆盖该区间的行并还原原文 */
export function fragmentsToSource(
  fragments: Fragment[],
  allLines: LayoutLine[],
): string {
  if (fragments.length === 0) return ''
  const min = Math.min(...fragments.map((f) => f.srcStart))
  const max = Math.max(...fragments.map((f) => f.srcEnd))
  const hitLines = allLines.filter(
    (l) =>
      l.fragments.some((f) => f.srcEnd > min) &&
      l.fragments.some((f) => f.srcStart < max),
  )
  if (hitLines.length === 0) return ''
  return linesToSource(hitLines)
}
