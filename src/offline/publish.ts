import { reactive } from 'vue'
import { kv } from './db'

const KEY = 'published-versions'

/** 每个主题当前「发布」的是第几版，默认 v1；演示台可模拟发布 v2 / 回退 */
const published = reactive<Record<string, number>>({})

export async function loadPublished(): Promise<void> {
  const data = await kv.get<Record<string, number>>(KEY)
  if (data) Object.assign(published, data)
}

export function publishedVersionOf(themeId: string): number {
  return published[themeId] ?? 1
}

export async function publishVersion(themeId: string, version: number): Promise<void> {
  published[themeId] = version
  await kv.put(KEY, { ...published })
}

export function snapshotPublished(): Record<string, number> {
  return { ...published }
}
