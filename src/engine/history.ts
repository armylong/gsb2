import type { CellValue, Sheet } from './types'

export interface Change {
  key: string
  before: CellValue
  after: CellValue
}

export interface Transaction {
  id: number
  label: string
  at: number
  changes: Change[]
  meta?: Record<string, unknown>
}

export class History {
  private undoStack: Transaction[] = []
  private redoStack: Transaction[] = []
  private seq = 0

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0
  }
  get undoLabel(): string | undefined {
    return this.undoStack.at(-1)?.label
  }
  get redoLabel(): string | undefined {
    return this.redoStack.at(-1)?.label
  }
  get undoCount(): number {
    return this.undoStack.length
  }
  get redoCount(): number {
    return this.redoStack.length
  }

  /** 记录一次由 after 为空的编辑（例如填充） */
  record(
    label: string,
    entries: { key: string; before: CellValue; afterRaw: string }[],
    meta?: Record<string, unknown>,
  ): void {
    if (entries.length === 0) return
    const changes: Change[] = entries.map((e) => ({
      key: e.key,
      before: e.before,
      after: { kind: 'empty', raw: e.afterRaw },
    }))
    this.push({ id: ++this.seq, label, at: Date.now(), changes, meta })
  }

  private push(tx: Transaction): void {
    this.undoStack.push(tx)
    while (this.undoStack.length > 60) this.undoStack.shift()
    this.redoStack = []
  }

  undo(sheet: Sheet): Transaction | undefined {
    const tx = this.undoStack.pop()
    if (!tx) return undefined
    for (let i = tx.changes.length - 1; i >= 0; i--) {
      const c = tx.changes[i]
      if (c.before.kind === 'empty') sheet.delete(c.key)
      else sheet.set(c.key, { ...c.before })
    }
    this.redoStack.push(tx)
    return tx
  }

  redo(sheet: Sheet): Transaction | undefined {
    const tx = this.redoStack.pop()
    if (!tx) return undefined
    for (const c of tx.changes) {
      if (c.after.raw.trim() === '') sheet.delete(c.key)
      else sheet.set(c.key, { ...c.after })
    }
    this.undoStack.push(tx)
    return tx
  }

  clear(): void {
    this.undoStack = []
    this.redoStack = []
  }
}

