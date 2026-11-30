import { kv } from './db'

const pinKey = (themeId: string) => `pin:${themeId}`

/** 阅读页当前钉住的版本；没有记录时返回 undefined，由调用方回退到发布版 */
export async function loadPinnedVersion(themeId: string): Promise<number | undefined> {
  return kv.get<number>(pinKey(themeId))
}

export async function savePinnedVersion(themeId: string, version: number): Promise<void> {
  await kv.put(pinKey(themeId), version)
}
