import type { ItemDef, LookItem, ResolvedLook, LookRef, ShowDef, SubstituteDef } from './types'

export const SLOT_LABEL: Record<ItemDef['slot'], string> = {
  head: '头面',
  neck: '颈肩',
  body: '上装',
  waist: '腰束',
  legs: '下装',
  feet: '足履',
  hands: '手持',
}

export const SLOT_ORDER: ItemDef['slot'][] = ['head', 'neck', 'body', 'waist', 'legs', 'feet', 'hands']

export const KIND_LABEL: Record<ItemDef['kind'], string> = {
  base: '底衣',
  outer: '外搭',
  prop: '道具',
}

export function allItems(show: ShowDef): ItemDef[] {
  return [...show.wardrobe, ...show.substitutes]
}

export function findItem(show: ShowDef, id: string): ItemDef | undefined {
  return allItems(show).find((it) => it.id === id)
}

export function findSubstitute(show: ShowDef, id: string): SubstituteDef | undefined {
  return show.substitutes.find((s) => s.id === id)
}

/** 一件衣物能否遮住/压住另一件：显式 covers，或同位置且层数更高。 */
export function covers(outer: LookItem, inner: LookItem): boolean {
  if (outer.id === inner.id) return false
  if (inner.originalId && outer.id === inner.originalId) return false
  if (outer.originalId && inner.id === outer.originalId) return false
  if (outer.covers?.includes(inner.id)) return true
  if (inner.originalId && outer.covers?.includes(inner.originalId)) return true
  return outer.slot === inner.slot && outer.layer > inner.layer
}

export function samePosition(a: LookItem, b: LookItem): boolean {
  return a.slot === b.slot && a.layer === b.layer
}

/** 把原始件 id 展开为实际穿的那件（替用品替换后）。 */
export function resolveItem(
  show: ShowDef,
  originalId: string,
  subs: Record<string, string>,
): { item: LookItem; badSub?: string } {
  const original = show.wardrobe.find((it) => it.id === originalId) ?? findItem(show, originalId)
  if (!original) {
    return {
      item: { id: originalId, name: originalId, kind: 'base', slot: 'body', layer: 0, color: '#ccc', cost: 1 },
      badSub: `找不到衣物 ${originalId}`,
    }
  }
  const subId = subs[originalId]
  if (subId) {
    const sub = findSubstitute(show, subId)
    if (sub && sub.replaces === originalId) {
      return {
        item: {
          ...sub,
          viaSub: sub,
          originalId,
        },
      }
    }
    return { item: { ...original }, badSub: `替用品 ${subId} 不适用于 ${original.name}` }
  }
  return { item: { ...original } }
}

export function sortByLayer(items: LookItem[], dir: 'inner-first' | 'outer-first' = 'inner-first'): LookItem[] {
  return [...items].sort((a, b) => {
    const slotDiff = SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot)
    if (slotDiff !== 0) return slotDiff
    const layerDiff = dir === 'inner-first' ? a.layer - b.layer : b.layer - a.layer
    if (layerDiff !== 0) return layerDiff
    return a.name.localeCompare(b.name, 'zh')
  })
}

/**
 * 解出一套实际穿着：应用替用品、剔除被替用品判为失效的配件、
 * 计算缺失的搭配件。
 */
export function resolveLook(show: ShowDef, ref: LookRef): ResolvedLook {
  const notes: string[] = []
  const badSubs: string[] = []
  const raw: LookItem[] = []

  for (const originalId of ref.items) {
    const { item, badSub } = resolveItem(show, originalId, ref.subs)
    if (badSub) badSubs.push(badSub)
    raw.push(item)
  }

  const subs: SubstituteDef[] = []
  for (const originalId of ref.items) {
    const subId = ref.subs[originalId]
    const sub = subId ? findSubstitute(show, subId) : undefined
    if (sub && sub.replaces === originalId) subs.push(sub)
  }

  const invalidated: { item: LookItem; by: SubstituteDef }[] = []
  for (const sub of subs) {
    for (const targetId of sub.invalidates ?? []) {
      const hit = raw.find((it) => it.id === targetId || it.originalId === targetId)
      if (hit && !invalidated.some((x) => x.item.id === hit.id)) {
        invalidated.push({ item: hit, by: sub })
        notes.push(`${sub.name} 让「${hit.name}」不再适用`)
      }
    }
  }

  const worn = sortByLayer(
    raw.filter((it) => !invalidated.some((x) => x.item.id === it.id)),
    'inner-first',
  )

  const missingCompanions: { item: ItemDef; requiredBy: ItemDef }[] = []
  for (const wearer of worn) {
    for (const reqId of wearer.requires ?? []) {
      const present = worn.some((it) => it.id === reqId || it.originalId === reqId)
      if (!present) {
        const req = findItem(show, reqId)
        if (req) {
          missingCompanions.push({ item: req, requiredBy: wearer })
          notes.push(`${wearer.name} 少了搭配件「${req.name}」`)
        }
      }
    }
  }

  for (const sub of subs) {
    if (sub.actionDelta !== 0) {
      notes.push(`${sub.name}：动作数 ${sub.actionDelta > 0 ? '+' : ''}${sub.actionDelta}`)
    }
  }

  return { items: worn, invalidated, missingCompanions, notes, badSubs }
}

/** 锁定件：短换装里不能脱（发妆、缝死的结）。 */
export function isLocked(it: LookItem): boolean {
  return !!it.locked
}
