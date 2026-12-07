import type { ReadonlyEquationState } from '../chem/types'

/** 宽松的磁盘结构，解析后逐项校验 */
interface RawFile {
  kind?: unknown
  selectedElement?: unknown
  equation?: unknown
}

/** 题目文件：只保留分子式与锁定提示，清掉学生试出来的未锁定系数 */
export interface ExerciseFile {
  kind: 'chem-exercise'
  version: 1
  savedAt: string
  equation: ReadonlyEquationState
}

/** 课堂过程文件：完整系数 + 老师正在查看的元素，可重新打开继续讲解 */
export interface SessionFile {
  kind: 'chem-session'
  version: 1
  savedAt: string
  selectedElement: string | null
  equation: ReadonlyEquationState
}

const STORAGE_KEY = 'chem-balance-autosave-v1'

function download(filename: string, text: string) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function sanitizeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '_') || 'exercise'
}

/** 导出题目：未锁定的系数清空，锁定项保留作为课堂提示 */
export function exportExercise(eq: ReadonlyEquationState) {
  const stripped: ReadonlyEquationState = {
    ...eq,
    left: eq.left.map((t) => ({
      ...t,
      coefficient: t.locked ? t.coefficient : null,
    })),
    right: eq.right.map((t) => ({
      ...t,
      coefficient: t.locked ? t.coefficient : null,
    })),
  }
  const payload: ExerciseFile = {
    kind: 'chem-exercise',
    version: 1,
    savedAt: new Date().toISOString(),
    equation: stripped,
  }
  download(`${sanitizeName(eq.title)}_题目.json`, JSON.stringify(payload, null, 2))
}

/** 导出解题过程：保留全部系数与当前查看元素 */
export function exportSession(eq: ReadonlyEquationState, selectedElement: string | null) {
  const payload: SessionFile = {
    kind: 'chem-session',
    version: 1,
    savedAt: new Date().toISOString(),
    selectedElement,
    equation: eq,
  }
  download(`${sanitizeName(eq.title)}_解题过程.json`, JSON.stringify(payload, null, 2))
}

export interface ImportedFile {
  type: 'exercise' | 'session'
  equation: ReadonlyEquationState
  selectedElement: string | null
}

export function importFile(file: File): Promise<ImportedFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result)) as RawFile
        const eq = data.equation as ReadonlyEquationState | undefined
        if (!eq || !Array.isArray(eq.left) || !Array.isArray(eq.right)) {
          reject(new Error('文件内容不是有效的配平练习文件'))
          return
        }
        if (data.kind === 'chem-exercise') {
          resolve({ type: 'exercise', equation: eq, selectedElement: null })
        } else if (data.kind === 'chem-session') {
          resolve({
            type: 'session',
            equation: eq,
            selectedElement:
              typeof data.selectedElement === 'string' ? data.selectedElement : null,
          })
        } else {
          reject(new Error('无法识别的文件类型（kind 字段缺失）'))
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error('JSON 解析失败'))
      }
    }
    reader.readAsText(file)
  })
}

/** 本地自动保存最近一次课堂过程，刷新页面不丢失 */
export function saveAutosave(eq: ReadonlyEquationState, selectedElement: string | null) {
  try {
    const payload: SessionFile = {
      kind: 'chem-session',
      version: 1,
      savedAt: new Date().toISOString(),
      selectedElement,
      equation: eq,
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // 存储满或隐私模式下静默失败，不影响课堂使用
  }
}

export function loadAutosave(): SessionFile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as SessionFile
    if (data.kind === 'chem-session' && data.equation) return data
    return null
  } catch {
    return null
  }
}

export function clearAutosave() {
  localStorage.removeItem(STORAGE_KEY)
}
