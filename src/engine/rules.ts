import type { AddCheck, Blocker, ItemDef, LookItem, RemoveCheck, ResolvedLook, ShowDef } from './types'
import { covers, findItem, resolveItem, samePosition } from './wardrobe'

/**
 * 试穿一件时，“挡住”只来自两种方向：
 * - 身上已经有一件把它压在里面（先脱外层才穿得进）
 * - 同一位置、同一层，彼此互斥
 * 反过来，把一件穿在已有内层的外面是正常动作，不算挡。
 */
function blockersFor(candidate: LookItem, worn: LookItem[]): Blocker[] {
  const out: Blocker[] = []
  for (const other of worn) {
    if (other.id === candidate.id) continue
    if (candidate.incompatibleWith?.includes(other.id) || other.incompatibleWith?.includes(candidate.id)) {
      out.push({ item: other, type: 'incompatible', message: `与「${other.name}」相冲，不能同台` })
      continue
    }
    if (covers(other, candidate)) {
      out.push({ item: other, type: 'covered-by', message: `被「${other.name}」挡在外面，得先取下它` })
      continue
    }
    if (samePosition(candidate, other)) {
      out.push({ item: other, type: 'same-slot', message: `和「${other.name}」占同一个位置` })
    }
  }
  return out
}

function companionsFor(candidate: LookItem, worn: LookItem[], show: ShowDef): ItemDef[] {
  const missing: ItemDef[] = []
  for (const reqId of candidate.requires ?? []) {
    const present = worn.some((it) => it.id === reqId || it.originalId === reqId)
    if (!present) {
      const req = findItem(show, reqId)
      if (req) missing.push(req)
    }
  }
  return missing
}

/** 试加一件：返回它被什么阻止、缺什么搭配件，以及是否已经穿着。 */
export function checkAdd(show: ShowDef, look: ResolvedLook, itemId: string): AddCheck {
  const { item: candidate } = resolveItem(show, itemId, {})
  const worn = look.items

  const found = worn.find((it) => it.id === candidate.id)
  if (found) {
    const missing = companionsFor(found, worn, show)
    return {
      status: missing.length ? 'missing-companion' : 'worn',
      blockers: [],
      missingCompanions: missing,
      message: missing.length
        ? `「${found.name}」已经穿着，但还缺 ${missing.map((m) => m.name).join('、')}`
        : `「${found.name}」已经在这套里`,
    }
  }

  const invalidated = look.invalidated.find(
    (x) => x.item.id === candidate.id || ('originalId' in x.item && x.item.originalId === candidate.id),
  )
  if (invalidated) {
    return {
      status: 'blocked',
      blockers: [
        {
          item: invalidated.item,
          type: 'incompatible',
          message: `本套用的替用品「${invalidated.by.name}」让这件不再适用`,
        },
      ],
      missingCompanions: [],
      invalidatedBy: invalidated.by,
      message: `替用品「${invalidated.by.name}」让「${candidate.name}」不再适用`,
    }
  }

  const blockers = blockersFor(candidate, worn)
  const missing = companionsFor(candidate, worn, show)

  if (blockers.length) {
    return {
      status: 'blocked',
      blockers,
      missingCompanions: missing,
      message: `「${candidate.name}」现在还穿不进去`,
    }
  }
  if (missing.length) {
    return {
      status: 'missing-companion',
      blockers: [],
      missingCompanions: missing,
      message: `「${candidate.name}」可以穿，但还缺搭配件 ${missing.map((m) => m.name).join('、')}`,
    }
  }
  return {
    status: 'ready',
    blockers: [],
    missingCompanions: [],
    message: `「${candidate.name}」可以直接加`,
  }
}

/** 试取下一件：谁压着它，必须先取谁；锁定件不能动。 */
export function checkRemove(show: ShowDef, look: ResolvedLook, itemId: string): RemoveCheck {
  const target = look.items.find((it) => it.id === itemId)
  if (!target) {
    const def = findItem(show, itemId)
    return {
      status: 'blocked',
      blockers: [],
      message: `「${def?.name ?? itemId}」本来就不在这套里`,
    }
  }
  if (target.locked) {
    return {
      status: 'blocked',
      blockers: [{ item: target, type: 'incompatible', message: '这件在短换装里不能脱' }],
      message: `「${target.name}」是锁定件，取不下来`,
    }
  }
  const blockers: Blocker[] = []
  for (const other of look.items) {
    if (other.id === target.id) continue
    if (covers(other, target)) {
      blockers.push({ item: other, type: 'covered-by', message: `先取下「${other.name}」` })
    } else if (samePosition(target, other)) {
      blockers.push({ item: other, type: 'same-slot', message: `「${other.name}」占着同一位置` })
    }
  }
  return {
    status: blockers.length ? 'blocked' : 'removable',
    blockers,
    message: blockers.length
      ? `「${target.name}」被挡住，要先取下 ${blockers.map((b) => b.item.name).join('、')}`
      : `「${target.name}」可以直接取下`,
  }
}
