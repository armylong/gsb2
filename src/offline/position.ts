import type { ReadingPosition } from '../types'
import { kv } from './db'

export const positionKey = (themeId: string) => `pos:${themeId}`

export async function loadPosition(themeId: string): Promise<ReadingPosition | undefined> {
  return kv.get<ReadingPosition>(positionKey(themeId))
}

export async function savePosition(themeId: string, pos: ReadingPosition): Promise<void> {
  await kv.put(positionKey(themeId), pos)
}

export async function clearPosition(themeId: string): Promise<void> {
  await kv.delete(positionKey(themeId))
}
