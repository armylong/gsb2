import { computed } from 'vue'
import { useStudio } from '../store/studio'
import { angleOf, itemSegments, paperLength, phiFromRotation } from '../core/geometry'
import type { PaperLayer, RingBand, RingItem, RingRange } from '../types'

export interface DraftPiece {
  item: RingItem
  layer: PaperLayer
  s0: number
  s1: number
}

export interface BoxPiece {
  key: string
  ringId: string
  ringName: string
  itemId: string
  item: RingItem
  layer: PaperLayer
  s0: number
  s1: number
  a0: number
  a1: number
  visibleArcs: [number, number][]
}

export interface RingFrame {
  ring: RingBand
  bottom: number
  top: number
  height: number
  index: number
}

const PAPER_MARGIN_MM = 14

export function arcsInFront(a: number, b: number, phi: number): [number, number][] {
  const out: [number, number][] = []
  const lo = phi - Math.PI / 2
  const hi = phi + Math.PI / 2
  if (b - a <= 1e-9) return out
  const kMin = Math.floor((lo - b) / (Math.PI * 2)) - 1
  const kMax = Math.ceil((hi - a) / (Math.PI * 2)) + 1
  for (let k = kMin; k <= kMax; k += 1) {
    const s0 = Math.max(a, lo + k * Math.PI * 2)
    const s1 = Math.min(b, hi + k * Math.PI * 2)
    if (s1 - s0 > 1e-7) out.push([s0, s1])
  }
  return out
}

export function arcX(angle: number, phi: number, radius: number): number {
  return radius * Math.sin(angle - phi)
}

export function arcDepth(angle: number, phi: number): number {
  return Math.cos(angle - phi)
}

/** 把一条或多条可见弧拼成指定高度的横带路径（相对筒心） */
export function bandPaths(
  arcs: [number, number][],
  phi: number,
  radius: number,
  yTop: number,
  height: number,
  cx = 0,
): string[] {
  const paths: string[] = []
  for (const [a, b] of arcs) {
    const steps = Math.max(2, Math.ceil((b - a) / (Math.PI / 64)))
    const top: string[] = []
    const bottom: string[] = []
    for (let i = 0; i <= steps; i += 1) {
      const ang = a + ((b - a) * i) / steps
      const x = cx + arcX(ang, phi, radius)
      top.push(`${x.toFixed(3)},${yTop.toFixed(3)}`)
      bottom.push(`${x.toFixed(3)},${(yTop + height).toFixed(3)}`)
    }
    paths.push(`M ${top.join(' L ')} L ${bottom.reverse().join(' L ')} Z`)
  }
  return paths
}

export function useLayout() {
  const studio = useStudio()
  const { state, displayRings, displayCircumference, ghostRings, ghostCircumference } = studio

  const circumference = computed(() => displayCircumference.value)
  const radius = computed(() => circumference.value / (2 * Math.PI))
  const phi = computed(() => phiFromRotation(state.rotation, state.back))

  const frames = computed<RingFrame[]>(() => {
    const rings = displayRings.value as RingBand[]
    const total = rings.reduce((sum: number, ring: RingBand) => sum + ring.height, 0)
    let fromTop = 0
    // 数组顺序即从上到下；每条纸圈的下沿高度以盒底为 0
    return rings.map((ring, index) => {
      const top = total - fromTop
      const bottom = top - ring.height
      fromTop += ring.height
      return { ring, bottom, top, height: ring.height, index }
    })
  })

  const boxHeight = computed(() => displayRings.value.reduce((sum: number, ring: RingBand) => sum + ring.height, 0))

  const paper = computed(() => {
    const C = circumference.value
    const widest = Math.max(...displayRings.value.map((ring: RingBand) => paperLength(C, ring.overlap)))
    const totalHeight = displayRings.value.reduce((sum: number, ring: RingBand) => sum + ring.height, 0)
    return {
      x: PAPER_MARGIN_MM,
      y: PAPER_MARGIN_MM,
      width: widest + PAPER_MARGIN_MM * 2,
      height: totalHeight + PAPER_MARGIN_MM * 2 + 6,
      margin: PAPER_MARGIN_MM,
      length: widest,
    }
  })

  const paperBands = computed(() => {
    const out: { ring: RingBand; y: number; height: number; length: number }[] = []
    let y = PAPER_MARGIN_MM
    for (const ring of displayRings.value) {
      out.push({ ring, y, height: ring.height, length: paperLength(circumference.value, ring.overlap) })
      y += ring.height
    }
    return out
  })

  function draftPieces(ring: RingBand, item: RingItem): DraftPiece[] {
    const seg = itemSegments(item, circumference.value, ring.overlap)
    const out: DraftPiece[] = []
    const push = (layer: PaperLayer, s0: number, s1: number) => {
      if (s1 - s0 <= 1e-6) return
      out.push({ item, layer, s0, s1 })
    }
    for (const r of seg.baseVisible) push('base', r.s0, r.s1)
    for (const r of seg.baseUnder) push('base-under', r.s0, r.s1)
    for (const r of seg.flap) push('flap', r.s0, r.s1)
    return out
  }

  const boxPieces = computed<BoxPiece[]>(() => {
    const out: BoxPiece[] = []
    const C = circumference.value
    const p = phi.value
    for (const frame of frames.value) {
      const ring: RingBand = frame.ring
      for (const item of ring.items as RingItem[]) {
        for (const piece of draftPieces(ring, item)) {
          const a0 = angleOf(piece.s0, C, ring.offset)
          const a1 = angleOf(piece.s1, C, ring.offset)
          const visibleArcs = arcsInFront(a0, a1, p)
          if (visibleArcs.length === 0) continue
          out.push({
            key: `${ring.id}:${item.id}:${piece.layer}:${piece.s0.toFixed(2)}`,
            ringId: ring.id,
            ringName: ring.name,
            itemId: item.id,
            item,
            layer: piece.layer,
            s0: piece.s0,
            s1: piece.s1,
            a0,
            a1,
            visibleArcs,
          })
        }
      }
    }
    return out
  })

  const ghostPieces = computed<BoxPiece[]>(() => {
    if (!ghostRings.value) return []
    const out: BoxPiece[] = []
    const C = ghostCircumference.value
    const p = phi.value
    for (const ring of ghostRings.value as RingBand[]) {
      for (const item of ring.items as RingItem[]) {
        const seg = itemSegments(item, C, ring.overlap)
        for (const r of seg.baseVisible) {
          const a0 = angleOf(r.s0, C, ring.offset)
          const a1 = angleOf(r.s1, C, ring.offset)
          const visibleArcs = arcsInFront(a0, a1, p)
          if (visibleArcs.length === 0) continue
          out.push({
            key: `g:${ring.id}:${item.id}:${r.s0.toFixed(2)}`,
            ringId: ring.id,
            ringName: ring.name,
            itemId: item.id,
            item,
            layer: 'base',
            s0: r.s0,
            s1: r.s1,
            a0,
            a1,
            visibleArcs,
          })
        }
      }
    }
    return out
  })

  const secondRingShift = computed(() => {
    const rings = displayRings.value
    if (rings.length < 2) return null
    return studio.markShift.value
  })

  return {
    state,
    displayRings,
    displayCircumference,
    activeRing: studio.activeRing,
    selectedRing: studio.selectedRing,
    selectedItem: studio.selectedItem,
    ghostRings,
    ghostCircumference,
    circumference,
    radius,
    phi,
    frames,
    boxHeight,
    paper,
    paperBands,
    draftPieces,
    boxPieces,
    ghostPieces,
    secondRingShift,
  }
}
