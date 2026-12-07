import type { Addr } from './types'
import { COLS, ROWS } from './types'

export function colName(c: number): string {
  let n = c
  let s = ''
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

export function rowName(r: number): string {
  return String(r)
}

export function addrName(a: Addr): string {
  return colName(a.c) + rowName(a.r)
}

export function keyOf(a: Addr): string {
  return addrName(a)
}

export function parseAddrName(s: string): Addr | null {
  const m = /^([A-Z]+)([0-9]+)$/.exec(s.toUpperCase())
  if (!m) return null
  let c = 0
  const letters = m[1]
  for (const ch of letters) {
    c = c * 26 + (ch.charCodeAt(0) - 64)
  }
  const r = Number(m[2])
  if (r < 1 || r > ROWS || c < 1 || c > COLS) return null
  return { r, c }
}

export function inBounds(a: Addr): boolean {
  return a.r >= 1 && a.r <= ROWS && a.c >= 1 && a.c <= COLS
}

export function clampAddr(a: Addr): Addr {
  return {
    r: Math.min(ROWS, Math.max(1, a.r)),
    c: Math.min(COLS, Math.max(1, a.c)),
  }
}
