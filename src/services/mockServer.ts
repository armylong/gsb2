import type { SimConfig } from '../models'

/** 服务端实际存下的文件记录,对账时按内容指纹检索 */
export interface ServerStoredFile {
  serverId: string
  contentHash: string
  fileName: string
  size: number
  totalChunks: number
  receivedAt: number
}

export interface UploadCallbacks {
  onProgress: (sentChunks: number, totalChunks: number) => void
  onConfirmed: (file: ServerStoredFile) => void
  /** 分片全部发完,但回执在最后一跳丢失 */
  onAckLost: () => void
  onError: (message: string, cancelled: boolean) => void
}

export interface UploadOptions {
  contentHash: string
  fileName: string
  size: number
  config: SimConfig
  /** 断点续传:从第几片开始发(前面的分片服务端已确认) */
  resumeFrom: number
  /** 本尝试是否注入分片失败(同一笔任务只在首次尝试注入) */
  injectChunkFailure: boolean
  callbacks: UploadCallbacks
}

export interface UploadHandle {
  cancel: () => void
}

const delay = (ms: number): { promise: Promise<void>; cancel: () => void } => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const promise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  return { promise, cancel: () => clearTimeout(timer) }
}

/**
 * 模拟投稿服务端:
 * - 按分片接收,带可控耗时与失败位置
 * - ackLost 时文件其实已落库;ackLostGone 时连服务端也没存住
 * - 对账接口按内容指纹回答“到底收没收到”
 */
export class MockServer {
  private stored = new Map<string, ServerStoredFile>()
  private seq = 0

  reset(): void {
    this.stored.clear()
    this.seq = 0
  }

  /** 对账:回执丢失后,凭内容指纹查询服务端是否真的收到 */
  reconcile(contentHash: string): ServerStoredFile | null {
    return this.stored.get(contentHash) ?? null
  }

  storedFiles(): ServerStoredFile[] {
    return [...this.stored.values()]
  }

  upload(opts: UploadOptions): UploadHandle {
    const { config, callbacks } = opts
    let cancelled = false
    let settled = false
    let waiting: { cancel: () => void } | undefined
    let sent = opts.resumeFrom

    const storeFile = (): ServerStoredFile => {
      const existing = this.stored.get(opts.contentHash)
      if (existing) return existing
      const file: ServerStoredFile = {
        serverId: `srv_${(++this.seq).toString(36)}_${opts.contentHash.slice(0, 6)}`,
        contentHash: opts.contentHash,
        fileName: opts.fileName,
        size: opts.size,
        totalChunks: config.totalChunks,
        receivedAt: Date.now(),
      }
      this.stored.set(opts.contentHash, file)
      return file
    }

    const run = async (): Promise<void> => {
      while (sent < config.totalChunks) {
        // 分片失败只注入一次,且失败点尚未被续传跳过时才触发
        if (
          opts.injectChunkFailure &&
          config.mode === 'chunk' &&
          sent === config.failChunk &&
          sent >= opts.resumeFrom
        ) {
          if (cancelled) return
          settled = true
          callbacks.onError(`第 ${sent + 1} 片传送中断(模拟失败位置)`, false)
          return
        }

        const step = delay(Math.max(20, config.chunkMs))
        waiting = step
        await step.promise
        if (cancelled) return
        sent += 1
        callbacks.onProgress(sent, config.totalChunks)
      }

      if (cancelled) return
      settled = true

      if (config.mode === 'ackLost' || config.mode === 'ackLostGone') {
        // ackLost:文件确实收到了,只是回执丢了;ackLostGone:服务端也没存住
        if (config.mode === 'ackLost') storeFile()
        callbacks.onAckLost()
        return
      }
      callbacks.onConfirmed(storeFile())
    }

    void run()

    return {
      cancel: () => {
        if (cancelled || settled) return
        cancelled = true
        waiting?.cancel()
        callbacks.onError('已手动取消传送', true)
      },
    }
  }
}
