import type { ClothProject, Stitch, StitchConflict } from './types'

/**
 * 检测一根线里正反面衔接不上的位置。
 * 正常走线必须一针 down、一针 up 交替:
 * - 相邻两针同向(down→down / up→up):线段会在同一面起头又在同一面结束,
 *   说明中间少了一次穿针(或方向被改错)。
 */
export function findThreadConflicts(
  threadId: string,
  stitches: Stitch[],
): StitchConflict[] {
  const conflicts: StitchConflict[] = []
  for (let i = 1; i < stitches.length; i++) {
    const prev = stitches[i - 1]
    const cur = stitches[i]
    if (prev.dir === cur.dir) {
      const sideName = prev.dir === 'down' ? '反面' : '正面'
      conflicts.push({
        threadId,
        index: i - 1,
        kind: prev.dir === 'down' ? 'same-side-reach' : 'same-side-leave',
        message: `第 ${i} 针与第 ${i + 1} 针都落在${sideName}:中间缺一次穿针,线无法在这一面直接连过去`,
      })
    }
  }
  return conflicts
}

export function findAllConflicts(project: ClothProject): StitchConflict[] {
  return project.threads.flatMap((t) => findThreadConflicts(t.id, t.stitches))
}

/** 插入/删除后,某个冲突下标是否还存在(用于提示条定位) */
export function conflictAt(
  conflicts: StitchConflict[],
  threadId: string,
  index: number,
): StitchConflict | undefined {
  return conflicts.find((c) => c.threadId === threadId && c.index === index)
}
