import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDrillStore } from './drill'
import type { ContentBlob } from '../models'

let blobSeq = 0
function fakeBlob(kind: 'image' | 'text', fileName: string): ContentBlob {
  blobSeq += 1
  const payload = `payload-${blobSeq}-${Math.random()}`
  return {
    id: `blob_${blobSeq}`,
    kind,
    payload,
    fileName,
    caption: `说明 ${blobSeq}`,
    contentHash: `hash_${blobSeq}`,
    size: payload.length,
    createdAt: Date.now(),
  }
}

const flush = async (ms = 2000) => {
  await vi.advanceTimersByTimeAsync(ms)
}

describe('drill store 状态机', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    setActivePinia(createPinia())
  })
  afterEach(() => vi.useRealTimers())

  it('槽位容量:封面 1、正文配图 3、出处说明 2,超出被拒', () => {
    const store = useDrillStore()
    store.load()
    expect(store.addEntry('cover', fakeBlob('image', 'a.png'))).toBeNull()
    expect(store.addEntry('cover', fakeBlob('image', 'b.png'))).toContain('已满')

    for (let i = 0; i < 3; i++) expect(store.addEntry('figure', fakeBlob('image', 'f.png'))).toBeNull()
    expect(store.addEntry('figure', fakeBlob('image', 'f.png'))).toContain('已满')

    expect(store.addEntry('credit', fakeBlob('text', 'c.txt'))).toBeNull()
    expect(store.addEntry('credit', fakeBlob('text', 'c.txt'))).toBeNull()
    expect(store.addEntry('credit', fakeBlob('text', 'c.txt'))).toContain('已满')
  })

  it('重名文件靠内容指纹区分,两份都认得出来', () => {
    const store = useDrillStore()
    store.load()
    const b1 = fakeBlob('image', 'same.png')
    const b2 = fakeBlob('image', 'same.png')
    expect(b1.fileName).toBe(b2.fileName)
    expect(b1.contentHash).not.toBe(b2.contentHash)
    store.addEntry('figure', b1)
    store.addEntry('figure', b2)
    const entries = store.entriesOf(store.activeManuscriptId, 'figure')
    expect(store.attachmentById(entries[0].attachmentId)!.content.contentHash).toBe(b1.contentHash)
    expect(store.attachmentById(entries[1].attachmentId)!.content.contentHash).toBe(b2.contentHash)
  })

  it('分片失败后只续传未完成分片,重试不再失败并确认', async () => {
    const store = useDrillStore()
    store.load()
    store.updateSimConfig({ mode: 'chunk', totalChunks: 4, failChunk: 1, chunkMs: 50 })
    store.addEntry('figure', fakeBlob('image', 'x.png'))

    await flush(600)
    const failed = store.tasks[0]
    expect(failed.status).toBe('failed')
    expect(failed.sentChunks).toBe(1)

    store.retryTask(failed.id)
    const retry = store.tasks.find((t) => !t.superseded && t.attachmentId === failed.attachmentId)!
    expect(retry).not.toBe(failed)
    expect(retry.sentChunks).toBe(1)
    expect(failed.superseded).toBe(true)

    await flush(600)
    expect(retry.status).toBe('confirmed')
    expect(retry.sentChunks).toBe(4)
    expect(store.confirmedChecklist).toHaveLength(1)
  })

  it('传送中替换:旧任务脱钩,迟到确认只进记录,当前格走新文件', async () => {
    const store = useDrillStore()
    store.load()
    store.updateSimConfig({ mode: 'none', totalChunks: 6, chunkMs: 80 })
    const oldBlob = fakeBlob('image', 'old.png')
    store.addEntry('cover', oldBlob)

    await vi.advanceTimersByTimeAsync(200) // 旧任务传到一半
    const oldTask = store.tasks[0]
    expect(oldTask.status).toBe('uploading')
    expect(oldTask.sentChunks).toBeGreaterThan(0)

    const entryId = store.activeManuscript.entries[0].entryId
    const newBlob = fakeBlob('image', 'new.png')
    store.replaceEntry(entryId, newBlob)

    expect(oldTask.detached).toBe(true)
    const currentAtt = store.attachmentById(store.activeManuscript.entries[0].attachmentId)!
    expect(currentAtt.content.contentHash).toBe(newBlob.contentHash)

    await flush(2000)
    // 旧任务最终也确认了,但检查单只认当前槽位上的新文件
    expect(oldTask.status).toBe('confirmed')
    expect(store.confirmedChecklist).toHaveLength(1)
    expect(store.confirmedChecklist[0].attachment!.content.contentHash).toBe(newBlob.contentHash)
    // 迟到确认在审计里留痕
    expect(store.audit.some((e) => e.message.includes('迟到的确认'))).toBe(true)
  })

  it('传送中删除:旧任务脱钩且结果留档,槽位清空', async () => {
    const store = useDrillStore()
    store.load()
    store.updateSimConfig({ mode: 'none', totalChunks: 4, chunkMs: 60 })
    store.addEntry('cover', fakeBlob('image', 'g.png'))
    await vi.advanceTimersByTimeAsync(120)

    const oldTask = store.tasks[0]
    const entryId = store.activeManuscript.entries[0].entryId
    store.removeEntry(entryId)

    expect(store.activeManuscript.entries).toHaveLength(0)
    expect(oldTask.detached).toBe(true)

    await flush(1000)
    expect(oldTask.status).toBe('confirmed')
    expect(store.confirmedChecklist).toHaveLength(0)
  })

  it('ackLost 先对账:服务端收到则直接确认,不重传', async () => {
    const store = useDrillStore()
    store.load()
    store.updateSimConfig({ mode: 'ackLost', totalChunks: 3, chunkMs: 40 })
    store.addEntry('figure', fakeBlob('image', 'ack.png'))
    await flush(500)

    const task = store.tasks[0]
    expect(task.status).toBe('uncertain')
    // 未对账前不允许直接重试
    store.retryTask(task.id)
    expect(store.tasks.filter((t) => !t.superseded)).toHaveLength(1)

    store.reconcileTask(task.id)
    expect(task.status).toBe('confirmed')
    expect(task.serverFileId).toBeTruthy()
    expect(store.confirmedChecklist).toHaveLength(1)
  })

  it('ackLostGone 对账查无:标记从头重传,重试后成功', async () => {
    const store = useDrillStore()
    store.load()
    store.updateSimConfig({ mode: 'ackLostGone', totalChunks: 3, chunkMs: 40 })
    store.addEntry('figure', fakeBlob('image', 'gone.png'))
    await flush(500)

    const task = store.tasks[0]
    expect(task.status).toBe('uncertain')
    store.reconcileTask(task.id)
    expect(task.status).toBe('failed')
    expect(task.serverMissing).toBe(true)
    expect(task.sentChunks).toBe(0)

    store.retryTask(task.id)
    const retry = store.tasks.find((t) => !t.superseded && t.status !== 'cancelled')!
    expect(retry.sentChunks).toBe(0)
    await flush(500)
    expect(retry.status).toBe('confirmed')
  })

  it('两篇稿件清单互不干扰,切换后已确认与未完成分得清', async () => {
    const store = useDrillStore()
    store.load()
    store.updateSimConfig({ mode: 'none', totalChunks: 3, chunkMs: 40 })

    store.addEntry('cover', fakeBlob('image', 'ms1.png'))
    await flush(300)
    const ms1Id = store.activeManuscriptId
    expect(store.confirmedChecklist).toHaveLength(1)

    store.switchManuscript(store.manuscripts[1].id)
    expect(store.activeManuscript.entries).toHaveLength(0)
    expect(store.confirmedChecklist).toHaveLength(0)

    store.updateSimConfig({ mode: 'chunk', failChunk: 1, totalChunks: 3, chunkMs: 40 })
    store.addEntry('cover', fakeBlob('image', 'ms2.png'))
    await flush(400)
    expect(store.pendingTasks).toHaveLength(1)
    expect(store.pendingTasks[0].status).toBe('failed')

    // 切回第一篇:已确认项原样在,没有未完成项
    store.switchManuscript(ms1Id)
    expect(store.confirmedChecklist).toHaveLength(1)
    expect(store.pendingTasks).toHaveLength(0)
  })

  it('刷新页面后在途任务变为失败,已确认项保留,可继续', async () => {
    const store = useDrillStore()
    store.load()
    store.updateSimConfig({ mode: 'none', totalChunks: 4, chunkMs: 60 })
    store.addEntry('cover', fakeBlob('image', 'keep.png'))
    await flush(400)
    expect(store.tasks[0].status).toBe('confirmed')

    store.updateSimConfig({ mode: 'none', totalChunks: 4, chunkMs: 60 })
    store.addEntry('figure', fakeBlob('image', 'mid.png'))
    await vi.advanceTimersByTimeAsync(120)
    expect(store.tasks[1].status).toBe('uploading')

    // 模拟刷新:新 pinia、新 store,从 localStorage 恢复
    setActivePinia(createPinia())
    const reloaded = useDrillStore()
    reloaded.load()
    expect(reloaded.tasks[0].status).toBe('confirmed')
    expect(reloaded.tasks[1].status).toBe('failed')
    expect(reloaded.tasks[1].lastError).toContain('刷新')
    expect(reloaded.confirmedChecklist).toHaveLength(1)

    reloaded.retryTask(reloaded.tasks[1].id)
    const retry = reloaded.tasks.find((t) => !t.superseded && t.attachmentId === reloaded.tasks[1].attachmentId)!
    await flush(800)
    expect(retry.status).toBe('confirmed')
    expect(reloaded.confirmedChecklist).toHaveLength(2)
  })
})
