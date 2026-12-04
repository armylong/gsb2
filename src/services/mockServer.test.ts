import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MockServer } from './mockServer'
import type { SimConfig } from '../models'

const baseConfig: SimConfig = {
  chunkMs: 100,
  mode: 'none',
  failChunk: 1,
  totalChunks: 4,
}

describe('MockServer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('全程顺利:分片进度到满并确认,服务端落库', async () => {
    const server = new MockServer()
    const onProgress = vi.fn()
    const onConfirmed = vi.fn()
    const onAckLost = vi.fn()
    const onError = vi.fn()

    server.upload({
      contentHash: 'hash-a',
      fileName: 'a.png',
      size: 10,
      config: baseConfig,
      resumeFrom: 0,
      injectChunkFailure: false,
      callbacks: { onProgress, onConfirmed, onAckLost, onError },
    })

    await vi.advanceTimersByTimeAsync(500)

    expect(onProgress).toHaveBeenCalledTimes(4)
    expect(onConfirmed).toHaveBeenCalledTimes(1)
    expect(onAckLost).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    const file = onConfirmed.mock.calls[0][0]
    expect(file.contentHash).toBe('hash-a')
    expect(server.reconcile('hash-a')?.serverId).toBe(file.serverId)
  })

  it('分片失败:在指定分片中断,只重传失败片段后成功', async () => {
    const server = new MockServer()
    const first = {
      onProgress: vi.fn(),
      onConfirmed: vi.fn(),
      onAckLost: vi.fn(),
      onError: vi.fn(),
    }
    const failConfig: SimConfig = { ...baseConfig, mode: 'chunk', failChunk: 2 }

    server.upload({
      contentHash: 'hash-b',
      fileName: 'b.png',
      size: 10,
      config: failConfig,
      resumeFrom: 0,
      injectChunkFailure: true,
      callbacks: first,
    })
    await vi.advanceTimersByTimeAsync(500)

    expect(first.onError).toHaveBeenCalledTimes(1)
    expect(first.onError.mock.calls[0][1]).toBe(false)
    // 0、1 两片成功,第 2 片失败
    expect(first.onProgress).toHaveBeenLastCalledWith(2, 4)
    expect(server.reconcile('hash-b')).toBeNull()

    // 重试:从第 2 片续传,不再注入失败
    const second = {
      onProgress: vi.fn(),
      onConfirmed: vi.fn(),
      onAckLost: vi.fn(),
      onError: vi.fn(),
    }
    server.upload({
      contentHash: 'hash-b',
      fileName: 'b.png',
      size: 10,
      config: failConfig,
      resumeFrom: 2,
      injectChunkFailure: false,
      callbacks: second,
    })
    await vi.advanceTimersByTimeAsync(500)

    expect(second.onProgress.mock.calls).toEqual([[3, 4], [4, 4]])
    expect(second.onConfirmed).toHaveBeenCalledTimes(1)
    expect(server.reconcile('hash-b')).not.toBeNull()
  })

  it('ackLost:文件已落库但回执丢失,对账能查到', async () => {
    const server = new MockServer()
    const cb = {
      onProgress: vi.fn(),
      onConfirmed: vi.fn(),
      onAckLost: vi.fn(),
      onError: vi.fn(),
    }
    server.upload({
      contentHash: 'hash-c',
      fileName: 'c.png',
      size: 10,
      config: { ...baseConfig, mode: 'ackLost' },
      resumeFrom: 0,
      injectChunkFailure: false,
      callbacks: cb,
    })
    await vi.advanceTimersByTimeAsync(500)

    expect(cb.onAckLost).toHaveBeenCalledTimes(1)
    expect(cb.onConfirmed).not.toHaveBeenCalled()
    expect(server.reconcile('hash-c')).not.toBeNull()
  })

  it('ackLostGone:回执丢失且服务端没存住,对账查无此文件', async () => {
    const server = new MockServer()
    const cb = {
      onProgress: vi.fn(),
      onConfirmed: vi.fn(),
      onAckLost: vi.fn(),
      onError: vi.fn(),
    }
    server.upload({
      contentHash: 'hash-d',
      fileName: 'd.png',
      size: 10,
      config: { ...baseConfig, mode: 'ackLostGone' },
      resumeFrom: 0,
      injectChunkFailure: false,
      callbacks: cb,
    })
    await vi.advanceTimersByTimeAsync(500)

    expect(cb.onAckLost).toHaveBeenCalledTimes(1)
    expect(server.reconcile('hash-d')).toBeNull()
  })

  it('取消:在途任务被 cancel,回调标记 cancelled', async () => {
    const server = new MockServer()
    const cb = {
      onProgress: vi.fn(),
      onConfirmed: vi.fn(),
      onAckLost: vi.fn(),
      onError: vi.fn(),
    }
    const handle = server.upload({
      contentHash: 'hash-e',
      fileName: 'e.png',
      size: 10,
      config: baseConfig,
      resumeFrom: 0,
      injectChunkFailure: false,
      callbacks: cb,
    })
    await vi.advanceTimersByTimeAsync(150)
    handle.cancel()
    await vi.advanceTimersByTimeAsync(500)

    expect(cb.onError).toHaveBeenCalledTimes(1)
    expect(cb.onError.mock.calls[0][1]).toBe(true)
    expect(cb.onConfirmed).not.toHaveBeenCalled()
  })
})
