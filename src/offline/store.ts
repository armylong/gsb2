import { reactive, readonly } from 'vue'
import type { CleanupPreview, MissingFile, SavedRecord, SaveResult } from '../types'
import { blobs, kv } from './db'
import { DownloadAbortedError, FileMissingError, OfflineError, fetchAsset, fetchManifest } from '../mock/network'

export const recordKey = (themeId: string, version: number) => `${themeId}@v${version}`
const kvKey = (themeId: string, version: number) => `saved:${recordKey(themeId, version)}`
const KV_PREFIX = 'saved:'

export interface SyncProgress {
  running: boolean
  themeId: string | null
  version: number | null
  total: number
  completed: number
  currentId: string | null
  cacheHits: number
  downloaded: number
  doneIds: string[]
  missing: MissingFile[]
  aborted: boolean
  error: string | null
}

const progress = reactive<SyncProgress>({
  running: false,
  themeId: null,
  version: null,
  total: 0,
  completed: 0,
  currentId: null,
  cacheHits: 0,
  downloaded: 0,
  doneIds: [],
  missing: [],
  aborted: false,
  error: null,
})

const records = reactive(new Map<string, SavedRecord>())

const channel = new BroadcastChannel('laundry-db')

export async function refreshSaved(): Promise<void> {
  const all = await kv.all<SavedRecord>()
  // kv key 形如 saved:aqua-pro@v1，内存 Map 统一用逻辑 id aqua-pro@v1
  const entries = all
    .filter((x) => x.key.startsWith(KV_PREFIX))
    .map((x) => [x.key.slice(KV_PREFIX.length), x.value] as const)
  const keys = new Set(entries.map(([k]) => k))
  for (const k of [...records.keys()]) if (!keys.has(k)) records.delete(k)
  for (const [k, value] of entries) records.set(k, structuredClone(value))
}

channel.addEventListener('message', (e) => {
  if (e.data?.type === 'saved' || e.data?.type === 'removed') void refreshSaved()
})

export function getSaved(themeId: string, version: number): SavedRecord | undefined {
  return records.get(recordKey(themeId, version))
}

export function allSaved(): SavedRecord[] {
  return [...records.values()]
}

export function syncProgress() {
  return readonly(progress)
}

async function persistRecord(record: SavedRecord) {
  await kv.put(kvKey(record.themeId, record.version), record)
  records.set(recordKey(record.themeId, record.version), structuredClone(record))
  channel.postMessage({ type: 'saved', themeId: record.themeId, version: record.version })
}

function resetProgress(themeId: string, version: number, total: number) {
  Object.assign(progress, {
    running: true,
    themeId,
    version,
    total,
    completed: 0,
    currentId: null,
    cacheHits: 0,
    downloaded: 0,
    doneIds: [],
    missing: [],
    aborted: false,
    error: null,
  })
}

/**
 * 保存（或重试）某主题某版本的离线资料。
 * - 已在 IndexedDB 里的配图（包括别的主题存下的共用图）直接命中，不重复下载
 * - 缺文件：记录失败文件后继续，其余配图照常保存，旧版本记录完全不受影响
 * - 中断：已收到的部分立即落盘，下次重试接着下
 */
export async function saveForOffline(themeId: string, version: number): Promise<SaveResult> {
  if (progress.running) throw new Error('已有保存任务在进行中')
  let manifest
  try {
    manifest = await fetchManifest(themeId, version)
  } catch (err) {
    if (err instanceof OfflineError) {
      progress.error = '当前处于离线状态，无法从服务器获取新资料；已保存过的版本仍可阅读。'
    }
    throw err
  }

  resetProgress(themeId, version, manifest.assets.length)
  const storedAssets: SavedRecord['assets'] = {}
  const previous = getSaved(themeId, version)
  if (previous) Object.assign(storedAssets, previous.assets)

  for (const asset of manifest.assets) {
    progress.currentId = asset.id
    // 先查本地：本主题之前存过、或别的主题共用存过，都算命中
    const existing = await blobs.get(asset.id)
    if (existing) {
      progress.cacheHits += 1
      storedAssets[asset.id] = { size: existing.size, type: existing.type, url: asset.url }
      progress.completed += 1
      progress.doneIds.push(asset.id)
      continue
    }
    try {
      const blob = await fetchAsset(asset.id)
      await blobs.put(asset.id, blob)
      progress.downloaded += 1
      storedAssets[asset.id] = { size: blob.size, type: blob.type, url: asset.url }
      progress.completed += 1
      progress.doneIds.push(asset.id)
    } catch (err) {
      if (err instanceof FileMissingError) {
        progress.missing.push({ id: asset.id, url: asset.url, reason: '服务器返回 500：文件缺失' })
        continue
      }
      if (err instanceof DownloadAbortedError || err instanceof OfflineError) {
        // 中断或断网：把已经收到的部分落盘，标记为不完整
        progress.aborted = true
        progress.running = false
        const partial: SavedRecord = {
          themeId,
          version,
          savedAt: Date.now(),
          complete: false,
          manifest,
          assets: storedAssets,
          missing: [
            ...progress.missing,
            ...manifest.assets
              .filter((a) => !storedAssets[a.id] && !progress.missing.some((m) => m.id === a.id))
              .map((a) => ({ id: a.id, url: a.url, reason: err instanceof OfflineError ? '下载中断网' : '下载被手动中断' })),
          ],
        }
        await persistRecord(partial)
        return {
          status: 'interrupted',
          themeId,
          version,
          cacheHits: progress.cacheHits,
          downloaded: progress.downloaded,
          missing: partial.missing,
        }
      }
      throw err
    }
  }

  progress.running = false
  const complete = progress.missing.length === 0
  const record: SavedRecord = {
    themeId,
    version,
    savedAt: Date.now(),
    complete,
    manifest,
    assets: storedAssets,
    // progress 是 reactive 代理，IndexedDB 的结构化克隆不接受 Proxy，这里取纯数组
    missing: progress.missing.map((m) => ({ ...m })),
  }
  await persistRecord(record)
  return {
    status: complete ? 'complete' : 'failed',
    themeId,
    version,
    cacheHits: progress.cacheHits,
    downloaded: progress.downloaded,
    missing: progress.missing,
  }
}

function otherRecords(themeId: string, version: number): SavedRecord[] {
  return allSaved().filter((r) => !(r.themeId === themeId && r.version === version))
}

/** 清理预览：列出真正会删掉的配图，以及被其他版本/主题引用而保留的共用图 */
export function previewCleanup(themeId: string, version: number): CleanupPreview | null {
  const record = getSaved(themeId, version)
  if (!record) return null
  const others = otherRecords(themeId, version)
  const toDelete: CleanupPreview['toDelete'] = []
  const retained: CleanupPreview['retained'] = []

  for (const asset of record.manifest.assets) {
    const usedBy = others
      .filter((r) => r.manifest.assets.some((a) => a.id === asset.id))
      .map((r) => `${r.themeId} v${r.version}`)
    const stored = record.assets[asset.id]
    if (usedBy.length > 0) {
      retained.push({ id: asset.id, size: stored?.size ?? asset.declaredSize, url: asset.url, usedBy })
    } else if (stored) {
      toDelete.push({ id: asset.id, size: stored.size, url: asset.url })
    }
  }
  return {
    themeId,
    version,
    toDelete,
    retained,
    bytesFreed: toDelete.reduce((sum, f) => sum + f.size, 0),
  }
}

export async function removeSaved(themeId: string, version: number): Promise<CleanupPreview | null> {
  const preview = previewCleanup(themeId, version)
  if (!preview) return null
  for (const f of preview.toDelete) await blobs.delete(f.id)
  await kv.delete(kvKey(themeId, version))
  records.delete(recordKey(themeId, version))
  channel.postMessage({ type: 'removed', themeId, version })
  return preview
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate()
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 }
  }
  return null
}

/**
 * 仅删除保存记录（正文清单），保留配图 blob。
 * 同步刷新内存 Map，避免外部直接改 IndexedDB 后 getSaved 仍读到旧引用。
 */
export async function deleteRecordOnly(themeId: string, version: number): Promise<void> {
  await kv.delete(kvKey(themeId, version))
  records.delete(recordKey(themeId, version))
  channel.postMessage({ type: 'removed', themeId, version })
}
