import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manual } from '../src/data/manual.ts'
import { buildFolio } from '../src/lib/folio.ts'
import { ReaderController } from '../src/lib/controller.ts'
import type { AnchorRect, BlockRect } from '../src/lib/geometry.ts'
import type { Side } from '../src/lib/types.ts'

const index = buildFolio(manual)

interface FakeHost {
  scale: { left: number; right: number }
  content: { left: number; right: number }
  scroll: { left: number; right: number }
  viewport: { left: number; right: number }
  max: { left: number; right: number }
  anchors: AnchorRect[]
  blocks: BlockRect[]
  writes: Array<{ side: Side; top: number }>
  now: number
}

function makeHost(): FakeHost {
  // 用 1:1 像素的假布局：每段高 64px，章/节标题高 40px
  const anchors: AnchorRect[] = []
  const blockTop = new Map<string, number>()
  const blockHeight = new Map<string, number>()
  let top = 40
  let blockCursor = 40
  for (const chapter of manual) {
    anchors.push({ key: `ch:${chapter.id}`, kind: 'chapter', top, height: 40, chapterId: chapter.id, blockId: firstBlock(chapter) })
    top += 40
    for (const section of chapter.sections) {
      anchors.push({
        key: `sec:${section.id}`,
        kind: 'section',
        top,
        height: 32,
        chapterId: chapter.id,
        sectionId: section.id,
        blockId: index.sectionBlock.get(section.id) ?? '',
      })
      top += 32
      for (const para of section.paragraphs) {
        anchors.push({
          key: `p:${para.id}`,
          kind: 'paragraph',
          top,
          height: 64,
          chapterId: chapter.id,
          sectionId: section.id,
          paragraphId: para.id,
          blockId: index.paraBlock.get(para.id) ?? '',
        })
        top += 64
      }
    }
  }
  const blocks: BlockRect[] = []
  for (const block of index.blocks) {
    const cards: BlockRect['cards'] = []
    let cardHeight = 0
    if (block.kind === 'stretch') {
      for (const sectionId of block.sectionIds) {
        cards.push({ sectionId, top: blockCursor + 60 + cardHeight, height: 70 })
        cardHeight += 70
      }
    }
    const height = block.kind === 'plate' ? 420 : 70 + cardHeight + 40
    blocks.push({
      id: block.id,
      kind: block.kind,
      top: blockCursor,
      height,
      sectionIds: block.sectionIds,
      cards,
      refTops: {},
    })
    blockTop.set(block.id, blockCursor)
    blockHeight.set(block.id, height)
    blockCursor += height + 24
  }
  return {
    scale: { left: 1, right: 1 },
    content: { left: top + 400, right: blockCursor + 400 },
    scroll: { left: 0, right: 0 },
    viewport: { left: 600, right: 600 },
    max: { left: top + 400 - 600, right: blockCursor + 400 - 600 },
    anchors,
    blocks,
    writes: [],
    now: 0,
  }
}

function firstBlock(chapter: (typeof manual)[number]): string {
  const first = chapter.sections[0]
  return first ? index.sectionBlock.get(first.id) ?? '' : ''
}

function hostAdapter(h: FakeHost) {
  const listeners: Array<() => void> = []
  return {
    listeners,
    host: {
      measure: () => ({
        leftAnchors: h.anchors,
        leftContentEnd: h.content.left,
        leftMaxScroll: h.max.left,
        rightBlocks: h.blocks,
        rightContentEnd: h.content.right,
        rightMaxScroll: h.max.right,
      }),
      getScroll: (side: Side) => h.scroll[side],
      setScroll: (side: Side, top: number) => {
        h.scroll[side] = Math.max(0, Math.min(h.max[side], top))
        h.writes.push({ side, top: h.scroll[side] })
        listeners.forEach((fn) => fn())
      },
      viewport: (side: Side) => ({ width: 600, height: h.viewport[side] }),
      afterRender: (fn: () => void) => {
        h.anchors = h.anchors
        fn()
      },
      later: (fn: () => void, ms: number) => {
        setTimeout(fn, ms)
      },
    },
  }
}

function makeController(h: FakeHost) {
  const { host } = hostAdapter(h)
  let last = {} as ReturnType<ReaderController['uiState']>
  const controller = new ReaderController(index, host, (state) => {
    last = state
  })
  return { controller, last: () => last }
}

function userScroll(h: FakeHost, side: Side, top: number) {
  h.scroll[side] = Math.max(0, Math.min(h.max[side], top))
}

test('初始化：两栏从文稿开头对齐，联动开启', () => {
  const h = makeHost()
  const { controller, last } = makeController(h)
  controller.init()
  const left = controller.debugState().leftReading
  const right = controller.debugState().rightReading
  assert.equal(left?.blockId, 'plate:f1a')
  assert.equal(right?.block.id, 'plate:f1a')
  assert.equal(h.scroll.left, 0)
  assert.equal(h.scroll.right, 0)
  assert.ok(last().linkEnabled)
})

test('左栏引导：连续滚到无图区间时，右栏按小节切换卡片且不来回跳', () => {
  const h = makeHost()
  const { controller } = makeController(h)
  controller.init()
  const targets: string[] = []
  for (const key of ['p31a', 'p31b', 'p32a', 'p32b', 'p33a', 'p33b']) {
    const anchor = h.anchors.find((a) => a.key === `p:${key}`)!
    userScroll(h, 'left', anchor.top - 108)
    controller.onScroll('left', true)
    const state = controller.debugState()
    targets.push(state.rightReading?.block.id ?? 'none')
    assert.equal(state.leftReading?.anchor.key, `p:${key}`)
  }
  assert.deepEqual(targets, ['stretch:s31', 'stretch:s31', 'stretch:s31', 'stretch:s31', 'stretch:s31', 'stretch:s31'])
  // 卡片索引随小节推进，不回落
  const cards: string[] = []
  for (const key of ['p31a', 'p32a', 'p33a']) {
    const anchor = h.anchors.find((a) => a.key === `p:${key}`)!
    userScroll(h, 'left', anchor.top - 108)
    controller.onScroll('left', true)
    cards.push(controller.debugState().rightReading?.cardSectionId ?? 'none')
  }
  assert.deepEqual(cards, ['s31', 's32', 's33'])
})

test('右栏引导：滚到共享图版时左栏落到最近的引用小节', () => {
  const h = makeHost()
  const { controller } = makeController(h)
  controller.init()
  const block = h.blocks.find((b) => b.id === 'plate:f2a')!
  const s21 = h.anchors.find((a) => a.key === 'p:p21a')!
  userScroll(h, 'left', s21.top - 108) // 左栏正读到 2.1
  userScroll(h, 'right', block.top - 40)
  controller.onScroll('right', true)
  const state = controller.debugState()
  assert.equal(state.rightReading?.block.id, 'plate:f2a')
  assert.match(state.leftReading?.anchor.key ?? '', /s21|s22|s23/)
  assert.equal(state.activeSource, 'right')
})

test('图注展开只改变右栏高度，左栏阅读段落保持', () => {
  const h = makeHost()
  const { controller } = makeController(h)
  controller.init()
  const anchor = h.anchors.find((a) => a.key === 'p:p24a')!
  userScroll(h, 'left', anchor.top - 108)
  controller.onScroll('left', true)
  const before = h.scroll.left
  controller.toggleExpanded('f2a')
  return new Promise<void>((resolve) => {
    setTimeout(() => {
      // 展开后右栏高度增加 240px，左侧锚点不动
      assert.equal(h.scroll.left, before)
      assert.equal(controller.debugState().leftReading?.anchor.key, 'p:p24a')
      resolve()
    }, 30)
  })
})

test('回退恢复两栏位置与联动状态', () => {
  const h = makeHost()
  const { controller } = makeController(h)
  controller.init()
  const anchor = h.anchors.find((a) => a.key === 'p:p31a')!
  userScroll(h, 'left', anchor.top - 108)
  controller.onScroll('left', true)
  const before = { left: h.scroll.left, right: h.scroll.right, link: controller.uiState().linkEnabled }
  controller.jump({ kind: 'plate', id: 'f5b' })
  const jumped = h.scroll.left
  assert.notEqual(jumped, before.left)
  assert.ok(controller.canGoBack())
  controller.goBack()
  return new Promise<void>((resolve) => {
    setTimeout(() => {
      assert.equal(h.scroll.left, before.left)
      assert.equal(h.scroll.right, before.right)
      assert.equal(controller.uiState().linkEnabled, before.link)
      resolve()
    }, 30)
  })
})

test('关闭联动后两栏各自独立，重新打开由最近手势一侧引导', () => {
  const h = makeHost()
  const { controller } = makeController(h)
  controller.init()
  controller.toggleLink()
  assert.equal(controller.uiState().linkEnabled, false)
  const anchor = h.anchors.find((a) => a.key === 'p:p23a')!
  userScroll(h, 'left', anchor.top - 108)
  controller.onScroll('left', true)
  assert.equal(h.scroll.right, 0, '关闭联动时右栏不动')
  const block = h.blocks.find((b) => b.id === 'stretch:s31')!
  userScroll(h, 'right', block.top + 30)
  controller.onScroll('right', true)
  controller.toggleLink()
  assert.equal(controller.uiState().linkEnabled, true)
  assert.equal(controller.debugState().activeSource, 'right')
})

test('尺寸变化后按锚点恢复，而不是按像素比例漂移', () => {
  const h = makeHost()
  const { controller } = makeController(h)
  controller.init()
  const anchor = h.anchors.find((a) => a.key === 'p:p22b')!
  userScroll(h, 'left', anchor.top - 108)
  controller.onScroll('left', true)
  const before = controller.debugState().leftReading?.anchor.key
  // 字体变大：所有锚点下移 12%
  for (const a of h.anchors) a.top = Math.round(a.top * 1.12)
  for (const b of h.blocks) {
    b.top = Math.round(b.top * 1.12)
    b.cards = b.cards.map((c) => ({ ...c, top: Math.round(c.top * 1.12) }))
  }
  h.content.left = Math.round(h.content.left * 1.12)
  h.content.right = Math.round(h.content.right * 1.12)
  h.max.left = Math.round(h.max.left * 1.12)
  h.max.right = Math.round(h.max.right * 1.12)
  controller.layoutChanged('resize')
  assert.equal(controller.debugState().leftReading?.anchor.key, before)
})

test('高图版：右栏进度可跨过多个引用簇，左栏不会卡在同一节', () => {
  const h = makeHost()
  const { controller } = makeController(h)
  controller.init()
  // 把 f2a 撑得比视口高，模拟展开图注后的长图版
  const block = h.blocks.find((b) => b.id === 'plate:f2a')!
  const grow = 780
  block.height = 1200
  block.cards = []
  // 后续块整体下移，保持互斥
  for (const b of h.blocks) {
    if (b.top > block.top) b.top += grow
  }
  h.max.right += grow
  h.content.right += grow
  controller.layoutChanged('resize')
  const lefts: string[] = []
  for (const frac of [0.05, 0.2, 0.4, 0.6, 0.8, 0.95]) {
    userScroll(h, 'right', block.top - 40 + frac * (block.height - 566))
    controller.onScroll('right', true)
    const key = controller.debugState().leftReading?.anchor.key ?? ''
    lefts.push(key)
  }
  const unique = new Set(lefts)
  assert.ok(unique.size >= 2, `应至少跨两处引用，实际 ${[...unique].join(',')}`)
  assert.equal(controller.debugState().rightReading?.block.id, 'plate:f2a')
})
