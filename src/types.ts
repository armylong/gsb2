export interface Sel {
  paraId: string
  anchor: number
  focus: number
}

export function selStart(s: Sel): number {
  return Math.min(s.anchor, s.focus)
}

export function selEnd(s: Sel): number {
  return Math.max(s.anchor, s.focus)
}

export function selIsRange(s: Sel | null): boolean {
  return !!s && selStart(s) !== selEnd(s)
}

export interface LogEntry {
  id: number
  op: string
  before: string
  after: string
  note: string
}
