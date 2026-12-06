import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manual } from '../src/data/manual.ts'
import { blockForLeftKey, buildFolio, refsForBlock } from '../src/lib/folio.ts'

const index = buildFolio(manual)

test('共享图版只出一次，并登记所有引用小节', () => {
  const blocks = index.blocks.filter((b) => b.kind === 'plate')
  const f2a = blocks.filter((b) => b.kind === 'plate' && b.figureId === 'f2a')
  assert.equal(f2a.length, 1, '图 2-A 在册内只出现一次')
  assert.deepEqual(f2a[0].sectionIds, ['s21', 's22', 's23'], '三节共用同一图版')
  assert.deepEqual(index.blockRefs.get('plate:f2a'), ['p21a', 'p21b', 'p22a', 'p22b', 'p23a', 'p23b'])
})

test('连续无图小节合并为一个无图区间', () => {
  const stretch = index.blocks.find((b) => b.id === 'stretch:s31')
  assert.ok(stretch && stretch.kind === 'stretch')
  assert.deepEqual(stretch.sectionIds, ['s31', 's32', 's33'])
  assert.equal(index.sectionBlock.get('s32'), 'stretch:s31')
})

test('每个段落都能落到一个右栏块', () => {
  for (const chapter of manual) {
    for (const section of chapter.sections) {
      for (const para of section.paragraphs) {
        const blockId = blockForLeftKey(index, `p:${para.id}`)
        assert.ok(blockId, `${para.id} 应有对应图版`)
        assert.ok(index.blockById.get(blockId!), `${blockId} 应存在`)
      }
    }
  }
})

test('小节对应的图版按首次提图顺序排列', () => {
  const s41 = index.sectionBlock.get('s41')
  assert.equal(s41, 'plate:f4a')
  const s42 = index.sectionBlock.get('s42')
  assert.equal(s42, 'plate:f4b')
})

test('一张图可被多处引用，引用顺序按文档顺序', () => {
  const refs = refsForBlock(index, 'plate:f1a')
  assert.deepEqual(refs.map((r) => r.paragraphId), ['p11a', 'p11b', 'p11c', 'p24a', 'p24b'])
  assert.deepEqual(refs.map((r) => r.sectionId), ['s11', 's11', 's11', 's24', 's24'])
})

test('跨章引用目标存在', () => {
  const targets = new Set<string>()
  for (const chapter of manual) {
    for (const section of chapter.sections) {
      targets.add(`sec:${section.id}`)
      for (const para of section.paragraphs) {
        for (const part of para.text) {
          if (typeof part === 'object' && part.kind !== 'plate') {
            const key = part.kind === 'section' ? `sec:${part.targetId}` : `p:${part.targetId}`
            assert.ok(index.leftAnchorByKey.has(key), `${key} 应是有效锚点`)
          }
        }
      }
    }
  }
})
