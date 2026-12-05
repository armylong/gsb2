/* 引擎逻辑冒烟测试：用 esbuild 打包后由 node 运行，不依赖浏览器。 */
import { resolveNode } from '../src/cascade/engine'
import { selectorSpecificity } from '../src/cascade/selector'
import { createInitialStates } from '../src/data/tree'
import {
  createPainConfig,
  createOrderConfig,
  createImportantConfig,
  createWhereConfig,
  createSpecificityConfig,
  createInheritConfig,
} from '../src/data/configs'

let failures = 0
let passes = 0

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passes++
    console.log(`  ✓ ${msg}`)
  } else {
    failures++
    console.error(`  ✗ ${msg}`)
  }
}

function winnerId(config: ReturnType<typeof createPainConfig>, nodeId: string, prop: any, ctx?: any): string | null {
  const res = resolveNode(config, nodeId, ctx ?? { states: createInitialStates(), hoveredId: null })
  const pr = res.props[prop]
  return pr.winner?.rule.id ?? pr.inherited?.rule.id ?? null
}

function winnerValue(config: ReturnType<typeof createPainConfig>, nodeId: string, prop: any, ctx?: any): string | null {
  const res = resolveNode(config, nodeId, ctx ?? { states: createInitialStates(), hoveredId: null })
  const pr = res.props[prop]
  return pr.winner?.decl.value ?? pr.inherited?.decl.value ?? null
}

const baseCtx = () => ({ states: createInitialStates(), hoveredId: null as string | null })
const activeCardCtx = () => {
  const states = createInitialStates()
  states['card'] = { active: true, open: false }
  return { states, hoveredId: null as string | null }
}
const openCardCtx = () => {
  const states = createInitialStates()
  states['card'] = { active: false, open: true }
  return { states, hoveredId: null as string | null }
}
const hoverFrameCtx = () => ({ states: createInitialStates(), hoveredId: 'frame' })

console.log('\n[1] 特异性计算')
assert(JSON.stringify(selectorSpecificity('.lesson-card')) === JSON.stringify([0, 1, 0]), '.lesson-card = (0,1,0)')
assert(JSON.stringify(selectorSpecificity('.deck-page > article')) === JSON.stringify([0, 1, 1]), '.deck-page > article = (0,1,1)')
assert(JSON.stringify(selectorSpecificity('.lesson-card.is-active')) === JSON.stringify([0, 2, 0]), '.lesson-card.is-active = (0,2,0)')
assert(JSON.stringify(selectorSpecificity('[data-kind="featured"]')) === JSON.stringify([0, 1, 0]), '属性选择器 = (0,1,0)')
assert(JSON.stringify(selectorSpecificity(':where(.lesson-card)')) === JSON.stringify([0, 0, 0]), ':where() = (0,0,0)')
assert(JSON.stringify(selectorSpecificity('.card-frame:hover')) === JSON.stringify([0, 2, 0]), ':hover 伪类算一个类 = (0,2,0)')

console.log('\n[2] 默认痛点配置：用户场景')
{
  const cfg = createPainConfig()
  assert(winnerId(cfg, 'card', 'border-color') === 'r-page-article', '卡片边线胜者 = 页面结构规则 r-page-article')
  assert(winnerValue(cfg, 'card', 'border-color') === '#0f766e', '卡片边线颜色 = #0f766e（青绿）')
  assert(winnerValue(cfg, 'card', 'border-width') === '2px', '卡片边线宽度 = 2px')
  assert(winnerId(cfg, 'card', 'color') === 'r-mine-card', '卡片前景胜者 = r-mine-card')
  assert(winnerValue(cfg, 'card', 'color') === '#111827', '卡片前景 = #111827')
  assert(winnerId(cfg, 'frame', 'border-color') === 'r-page-frame', '内框边线胜者 = 页面后代规则 r-page-frame')
  assert(winnerValue(cfg, 'frame', 'background-color') === '#ecfeff', '内框底色 = #ecfeff')
  assert(winnerId(cfg, 'text', 'color') === 'r-mine-card', '正文段落颜色从最近的卡片层继承 r-mine-card（卡片直接设了 color）')
  assert(winnerValue(cfg, 'text', 'color') === '#111827', '正文段落继承卡片色 = #111827')
  assert(winnerId(cfg, 'page-title', 'color') === 'r-page-color', '页标题（卡片之外）沿继承找到页面组 r-page-color')
  assert(winnerValue(cfg, 'page-title', 'color') === '#334155', '页标题继承页面色 = #334155')
  assert(winnerId(cfg, 'card-title', 'color') === 'r-mine-card', '卡片标题继承到卡片自身的 r-mine-card 颜色（多跳继承）')
  assert(winnerId(cfg, 'chip', 'color') === 'r-chip', '重点标签前景 = r-chip')
  const res = resolveNode(cfg, 'card', baseCtx())
  const oldCard = res.nonMatching.find((n) => n.rule.id === 'r-old-card')
  assert(Boolean(oldCard), '旧 .card 规则出现在未命中清单')
  assert((oldCard?.reason ?? '').includes('card'), '未命中原因指出缺少 .card 类')
  assert(res.disabled.some((d) => d.rule.id === 'r-force-card' && d.groupDisabled), '!important 组默认整组关闭')
}

console.log('\n[3] 状态改变重算')
{
  const cfg = createPainConfig()
  assert(winnerId(cfg, 'card', 'border-color', activeCardCtx()) === 'r-mine-active', '激活态：紫色复合规则接管')
  assert(winnerValue(cfg, 'card', 'border-color', activeCardCtx()) === '#7c3aed', '激活态边线 = #7c3aed')
  assert(winnerId(cfg, 'card', 'background-color', openCardCtx()) === 'r-mine-open', '展开态：暖色底色规则 (0,2,0) 接管')
  assert(winnerId(cfg, 'frame', 'border-color', hoverFrameCtx()) === 'r-frame-hover', '悬停内框：同特异性但更晚的 :hover 规则胜')
}

console.log('\n[4] 开启 !important 组后次序反转')
{
  const cfg = createPainConfig()
  cfg.groups.find((g) => g.id === 'g-force')!.enabled = true
  assert(winnerId(cfg, 'card', 'border-color') === 'r-force-card', '重要组开启：r-force-card 胜')
  assert(winnerValue(cfg, 'card', 'border-style') === 'double', '重要边线样式 = double')
  assert(winnerValue(cfg, 'card', 'background-color') === '#fee2e2', '重要底色 = #fee2e2')
}

console.log('\n[5] 顺序对决')
{
  const cfg = createOrderConfig()
  assert(winnerId(cfg, 'card', 'border-color') === 'r-order-blue', '默认顺序：后写的蓝胜')
  const redGroup = cfg.groups.find((g) => g.id === 'g-order-red')!
  const blueGroup = cfg.groups.find((g) => g.id === 'g-order-blue')!
  const ri = cfg.groups.indexOf(redGroup)
  const bi = cfg.groups.indexOf(blueGroup)
  cfg.groups[ri] = blueGroup
  cfg.groups[bi] = redGroup // 交换后蓝在前、红在后
  assert(winnerId(cfg, 'card', 'border-color') === 'r-order-red', '把蓝组移到红组前面：红胜（顺序翻转）')
  const cfg2 = createOrderConfig()
  cfg2.groups.find((g) => g.id === 'g-order-blue')!.rules[0].enabled = false
  assert(winnerId(cfg2, 'card', 'border-color') === 'r-order-red', '关掉蓝规则：红直接生效')
}

console.log('\n[6] !important 反转')
{
  const cfg = createImportantConfig()
  assert(winnerId(cfg, 'card', 'border-color') === 'r-imp-force', '默认：低权重 !important 琥珀胜')
  assert(winnerValue(cfg, 'card', 'border-width') === '1px', '重要规则自带 1px')
  cfg.groups.find((g) => g.id === 'g-imp-force')!.rules[0].enabled = false
  assert(winnerId(cfg, 'card', 'border-color') === 'r-imp-high', '关掉重要规则：高特异性天蓝接管')
  assert(winnerValue(cfg, 'card', 'border-width') === '3px', '高特异性规则宽度 = 3px')
}

console.log('\n[7] :where 零特异性')
{
  const cfg = createWhereConfig()
  assert(winnerId(cfg, 'card', 'border-color') === 'r-where-class', '默认：普通单类红胜，:where 绿输')
  cfg.groups.find((g) => g.id === 'g-where-class')!.rules[0].enabled = false
  assert(winnerId(cfg, 'card', 'border-color') === 'r-where-zero', '关掉红规则：:where 绿才出现')
}

console.log('\n[8] 属性选择器 + 状态复合')
{
  const cfg = createSpecificityConfig()
  assert(winnerId(cfg, 'card', 'border-color') === 'r-spec-attr', '默认：同权且更晚的属性选择器粉胜')
  assert(winnerId(cfg, 'card', 'border-color', activeCardCtx()) === 'r-spec-active', '激活：(0,2,0) 状态复合绿胜')
  const cfg2 = createSpecificityConfig()
  cfg2.groups.find((g) => g.id === 'g-spec-attr')!.rules[0].enabled = false
  assert(winnerId(cfg2, 'card', 'border-color') === 'r-spec-class', '关掉粉：同权剩余中更晚? 蓝组在 attr 前，base 不算 color → 蓝胜')
}

console.log('\n[9] 继承寻源')
{
  const cfg = createInheritConfig()
  assert(winnerId(cfg, 'text', 'color') === 'r-inh-page', '正文段落 color 来源 = 页面组 r-inh-page')
  assert(winnerValue(cfg, 'text', 'color') === '#0d9488', '继承值 = #0d9488')
  assert(winnerId(cfg, 'card-title', 'color') === 'r-inh-title', '标题被直接声明切断继承')
  assert(winnerValue(cfg, 'card-title', 'color') === '#0f172a', '标题色 = #0f172a')
}

console.log(`\n结果：${passes} 通过，${failures} 失败`)
if (failures > 0) process.exit(1)
