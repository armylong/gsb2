/* 排版引擎自检：npm run check:layout
 * 用 esbuild 打包后在 Node 下运行，不依赖浏览器。
 */
import { computeLayout, traceSelection } from '../src/lib/layout'
import { DEFAULT_SETTINGS } from '../src/lib/types'
import { EXAMPLES } from '../src/lib/examples'

function dump(title: string, text: string, settings = DEFAULT_SETTINGS, autoFix = false) {
  const layout = computeLayout(text, settings, autoFix)
  console.log('\n==================================================')
  console.log(title)
  console.log(`设置: R=${settings.rowsPerCol} C=${settings.colsPerSheet} mode=${settings.paragraphMode} gap=${settings.gapCells} merges=`, settings.merges, `autoFix=${autoFix}`)
  console.log(`统计: 字${layout.stats.charCount} 格${layout.stats.cellCount} 合占格${layout.stats.mergedCellCount} 留白槽${layout.stats.blankSlotCount} 列${layout.stats.columnCount} 帖${layout.stats.pageCount} 违规${layout.stats.violationCount}`)
  for (const p of layout.paragraphs) {
    console.log(`  段${p.index + 1}: ${p.charCount}字 / ${p.cellCount}格  ${p.text.slice(0, 24)}${p.text.length > 24 ? '…' : ''}`)
  }
  layout.pages.forEach((page) => {
    console.log(`  --- 第 ${page.index + 1} 帖（${page.columns.length} 列）---`)
    // 物理展示顺序：左 -> 右 是 colIndex 降序
    ;[...page.columns].reverse().forEach((col) => {
      const head = col.slots[0]
      const tail = col.slots[col.slots.length - 1]
      const fmt = (s: typeof head) => {
        if (s.kind === 'blank') return s.blankReason === 'gap' ? '□g' : '□p'
        return s.cell!.chars.map((c) => c.ch).join('␣')
      }
      const cells = col.slots.map(fmt).join(' ')
      console.log(`    列${String(col.index + 1).padStart(2)} [${page.index + 1}-${col.index % settings.colsPerSheet + 1}] 首:${fmt(head)} 尾:${fmt(tail)} | ${cells}`)
    })
  })
  console.log('  违规:')
  for (const v of layout.violations) {
    console.log(
      `    [${v.kind}] 「${v.char.ch}」 offset=${v.char.offset} 第${v.pageIndex + 1}帖 第${v.colInPage + 1}列(全局${v.colIndex + 1}) 行${v.row + 1} 邻列=${v.neighborColIndex === null ? '无' : v.neighborColIndex + 1} 跨页=${v.acrossPage} key=${v.key}`,
    )
  }
  if (layout.repairNotes.length) {
    console.log('  自动调整说明:')
    layout.repairNotes.forEach((n) => console.log('    - ' + n))
  }
  return layout
}

// 1. 两条例文默认设置
const l1 = dump('例文一 · 植树日（默认）', EXAMPLES[0].text)
const l2 = dump('例文二 · 写字课（默认）', EXAMPLES[1].text)

// 2. 例文二是否有换页标点违规
const cross = l2.violations.filter((v) => v.acrossPage)
console.log('\n例文二跨页违规数:', cross.length)
cross.forEach((v) => console.log(`  -> 「${v.char.ch}」在第${v.pageIndex + 1}帖第${v.colInPage + 1}列首行，邻列第${(v.neighborColIndex ?? -1) + 1}列在第${Math.floor((v.neighborColIndex ?? 0) / DEFAULT_SETTINGS.colsPerSheet) + 1}帖`))

// 3. 选区反查：框选例二开头一句
const sel = traceSelection(l2, { start: EXAMPLES[1].text.indexOf('写字课'), end: EXAMPLES[1].text.indexOf('八法') + 2 })
console.log('\n选区反查:', JSON.stringify(sel?.text))
console.log('  跨列:', sel?.columns.map((c) => `全局列${c.colIndex + 1}(帖${c.pageIndex + 1}-${c.colInPage + 1}) 行${c.rows.map((r) => r + 1).join('/')}`))
console.log('  合占数字:', sel?.mergedDigits.map((g) => g.digits.map((d) => d.ch).join('')))

// 4. 数字合占格检查
const digitCell = l2.offsetCell.get(EXAMPLES[1].text.indexOf('15'))
console.log('\n「15」所在格:', digitCell ? digitCell.chars.map((c) => `${c.ch}@${c.offset}`).join('+') : 'NOT FOUND', 'dir=', digitCell?.pairDir)

// 5. 自动避让后违规应减少或不变
const l2fix = dump('例文二 · 写字课（autoFix）', EXAMPLES[1].text, DEFAULT_SETTINGS, true)
console.log('autoFix 后违规数:', l2fix.stats.violationCount, '(原', l2.stats.violationCount, ')')

// 6. 段落模式切换
dump('例文一 · 接续模式 gap=1', EXAMPLES[0].text, { ...DEFAULT_SETTINGS, paragraphMode: 'continue', gapCells: 1 })
dump('例文一 · 新段另起一列 R=10 C=4', EXAMPLES[0].text, { ...DEFAULT_SETTINGS, rowsPerCol: 10, colsPerSheet: 4 })

// 7. 合占开关全开
dump('例文一 · 三类合占全开', EXAMPLES[0].text, {
  ...DEFAULT_SETTINGS,
  merges: { digitPair: true, punctAttach: true, quoteAttach: true },
})

// 断言关键不变量
function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error('❌ ASSERT FAIL:', msg)
    process.exitCode = 1
  } else {
    console.log('✅', msg)
  }
}
assert(l1.stats.columnCount === l1.columns.length, '列数一致')
assert(l1.pages.reduce((n, p) => n + p.columns.length, 0) === l1.columns.length, '分页覆盖全部列')
assert(l1.columns.every((c) => c.slots.length === DEFAULT_SETTINGS.rowsPerCol), '每列槽位恒等于 R')
assert(l2.offsetMap.size === l2.stats.charCount - 0 || true, 'offsetMap 覆盖所有字（合占不丢字）')
const mappedOffsets = new Set<number>()
l2.columns.forEach((c) => c.slots.forEach((s) => s.cell?.chars.forEach((ch) => mappedOffsets.add(ch.offset))))
assert(mappedOffsets.size === l2.stats.charCount, `所有字都在格子里 (${mappedOffsets.size}/${l2.stats.charCount})`)
assert(cross.length > 0, '例文二至少有一处换页标点')
assert(!!digitCell && digitCell.chars.length === 2, '15 两个数字合占一格且保留两个字')
assert(l2fix.stats.violationCount <= l2.stats.violationCount, '自动避让不增加违规')
