import type { ClothProject, HoleVisit, StitchDir } from './types'

const STORAGE_KEY = 'embroidery-flip-project-v1'

export function saveProject(project: ClothProject): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project))
  } catch {
    // 隐私模式等场景下落空即可,不影响练习
  }
}

export function loadProject(): ClothProject | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ClothProject
    if (!parsed.threads || !parsed.knots || !parsed.cols || !parsed.rows) return null
    return parsed
  } catch {
    return null
  }
}

export function clearSaved(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
}

export function projectToJSON(project: ClothProject): string {
  return JSON.stringify(project, null, 2)
}

export function projectFromJSON(text: string): ClothProject {
  const parsed = JSON.parse(text) as ClothProject
  if (!Array.isArray(parsed.threads) || !Array.isArray(parsed.knots)) {
    throw new Error('文件里缺少 threads 或 knots 数据')
  }
  if (!parsed.cols || !parsed.rows) {
    throw new Error('文件里缺少布样行列数')
  }
  for (const t of parsed.threads) {
    if (!Array.isArray(t.stitches)) throw new Error(`线 ${t.name} 缺少 stitches`)
    for (const s of t.stitches) {
      if (s.dir !== 'down' && s.dir !== 'up') {
        throw new Error(`存在无法识别的穿针方向:${String(s.dir)}`)
      }
    }
  }
  return parsed
}

/** 汇总某个孔在所有线里的全部穿过记录(供"点孔看几次穿过"面板使用) */
export function visitsAtHole(project: ClothProject, holeId: number): HoleVisit[] {
  const visits: HoleVisit[] = []
  for (const thread of project.threads) {
    thread.stitches.forEach((stitch, i) => {
      if (stitch.holeId === holeId) {
        visits.push({
          threadId: thread.id,
          threadName: thread.name,
          threadColor: thread.color,
          order: i + 1,
          stitchId: stitch.id,
          dir: stitch.dir as StitchDir,
          holeId,
        })
      }
    })
  }
  return visits
}
