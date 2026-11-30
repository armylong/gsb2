import { reactive } from 'vue'
import { ASSET_REGISTRY, DEFAULT_BROKEN_ASSETS, THEMES, getVersion } from '../data'

/** 离线：所有请求直接失败，模拟关掉网络 */
export class OfflineError extends Error {
  constructor(public url: string) {
    super('网络已断开（模拟）')
    this.name = 'OfflineError'
  }
}

/** 服务器上该文件缺失，返回 500 */
export class FileMissingError extends Error {
  constructor(
    public url: string,
    public fileId: string,
  ) {
    super(`服务器缺少文件：${fileId}`)
    this.name = 'FileMissingError'
  }
}

/** 下载被中断（演示按钮或一次性中断规则） */
export class DownloadAbortedError extends Error {
  constructor(public url: string) {
    super('下载已中断')
    this.name = 'DownloadAbortedError'
  }
}

const STORAGE_KEY = 'laundry-demo-network'

interface PersistedNetState {
  offline: boolean
  brokenAssets: string[]
  /** 第 N 个开始下载的配图会被掐断一次；null 表示不启用 */
  interruptNextAt: number | null
}

function loadState(): PersistedNetState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { offline: false, brokenAssets: [...DEFAULT_BROKEN_ASSETS], interruptNextAt: null, ...JSON.parse(raw) }
  } catch {
    /* 忽略损坏的本地配置 */
  }
  return { offline: false, brokenAssets: [...DEFAULT_BROKEN_ASSETS], interruptNextAt: null }
}

export const netState = reactive<PersistedNetState>(loadState())
// 首次访问时把默认故障配置落盘，方便演示台与测试直接读取
persistNetState()

export function persistNetState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(netState))
}

export function setOffline(v: boolean) {
  netState.offline = v
  if (v) abortAll('已切换到离线模式')
  persistNetState()
}

export function setBrokenAssets(ids: string[]) {
  netState.brokenAssets = ids
  persistNetState()
}

export function armOneShotInterrupt(nth: number) {
  netState.interruptNextAt = nth
  persistNetState()
}

export function clearInterruptRule() {
  netState.interruptNextAt = null
  persistNetState()
}

const LATENCY_MS = 280
const inflight = new Map<string, AbortController>()
let downloadSeq = 0

export function abortAll(reason = '手动中断') {
  for (const ctl of inflight.values()) ctl.abort(reason)
  inflight.clear()
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DownloadAbortedError('inflight'))
      },
      { once: true },
    )
  })
}

/** 模拟下载一张配图；所有失败都带可辨识的错误类型 */
export async function fetchAsset(id: string): Promise<Blob> {
  const reg = ASSET_REGISTRY[id]
  const url = `/mock-assets/${id}.svg`
  if (netState.offline) throw new OfflineError(url)
  if (!reg) throw new FileMissingError(url, id)
  if (netState.brokenAssets.includes(id)) throw new FileMissingError(url, id)

  const seq = ++downloadSeq
  const ctl = new AbortController()
  inflight.set(id, ctl)
  try {
    await delay(LATENCY_MS, ctl.signal)
    // 一次性中断规则：在第 N 个开始下载的文件上触发
    if (netState.interruptNextAt !== null && seq === netState.interruptNextAt) {
      netState.interruptNextAt = null
      persistNetState()
      throw new DownloadAbortedError(url)
    }
    return new Blob([reg.svg], { type: 'image/svg+xml' })
  } finally {
    inflight.delete(id)
  }
}

export function inflightCount(): number {
  return inflight.size
}

/** 拉取某主题某版本的清单（正文），断网时抛 OfflineError */
export async function fetchManifest(themeId: string, version: number) {
  if (netState.offline) throw new OfflineError(`/mock-manifest/${themeId}/v${version}.json`)
  await delay(200)
  const v = getVersion(themeId, version)
  if (!v) throw new FileMissingError(`/mock-manifest/${themeId}/v${version}.json`, `${themeId}@v${version}`)
  return structuredClone(v)
}

/** 演示台用：当前「服务器」上一共有哪些资料 */
export function listServerContent() {
  return THEMES.flatMap((t) =>
    t.versions.map((v) => ({
      themeId: t.id,
      machine: t.machine,
      version: v.version,
      assetCount: v.assets.length,
      cardCount: v.cards.length,
    })),
  )
}
