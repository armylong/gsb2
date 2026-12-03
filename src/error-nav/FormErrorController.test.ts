import { describe, expect, it, vi } from 'vitest'
import { createErrorHub } from './ErrorHub'
import { FormErrorController, type AsyncTaskSpec } from './FormErrorController'

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

interface S {
  a: string
  b: string
}

function makeController(opts: { debounce?: number; build: (s: S) => AsyncTaskSpec<S>[] }) {
  const hub = createErrorHub()
  const state: S = { a: 'old-a', b: 'keep-b' }
  const controller = new FormErrorController<S>({
    hub,
    getState: () => state,
    validate: () => [],
    buildAsyncTasks: opts.build,
    rerunDebounceMs: opts.debounce ?? 100_000,
  })
  return { hub, state, controller }
}

describe('FormErrorController 异步代次守卫（需求 4）', () => {
  it('提交后立即改字段：该车道旧结果被丢弃，其他车道仍适用的错误保留', async () => {
    const oldA = deferred<{ bad: boolean }>()
    const laneB = deferred<{ bad: boolean }>()

    const { hub, state, controller } = makeController({
      build: () => [
        {
          issueId: 'A:err',
          deps: ['a'],
          run: () => oldA.promise,
          toIssue: (r) =>
            r.bad ? { fieldKey: 'a', ruleId: 'stale', message: '旧的 A 错误（基于改前的值）', order: 1 } : null,
        },
        {
          issueId: 'B:err',
          deps: ['b'],
          run: () => laneB.promise,
          toIssue: (r) =>
            r.bad ? { fieldKey: 'b', ruleId: 'ok', message: 'B 仍然成立的错误', order: 2 } : null,
        },
      ],
    })

    const submitDone = controller.submit()
    await vi.waitFor(() => expect(hub.pendingCount.value).toBe(2))

    // 提交完马上改 A 字段
    state.a = 'new-a-fixed'
    controller.notifyChange('a')

    // 两条延迟结果先后回来：A 是旧值的错误，B 与本次修改无关
    oldA.resolve({ bad: true })
    laneB.resolve({ bad: true })
    await submitDone

    const ids = hub.issues.value.map((i) => i.id)
    expect(ids).toContain('B:err')
    expect(ids).not.toContain('A:err')
    expect(hub.issues.value.find((i) => i.id === 'B:err')?.message).toBe('B 仍然成立的错误')
  })

  it('编辑后防抖重跑：新检查通过则旧错误不会被重新盖回', async () => {
    const oldA = deferred<{ bad: boolean }>()
    let runs = 0

    const { hub, state, controller } = makeController({
      debounce: 20,
      build: () => [
        {
          issueId: 'A:err',
          deps: ['a'],
          run: () => {
            runs += 1
            return runs === 1 ? oldA.promise : Promise.resolve({ bad: false })
          },
          toIssue: (r) =>
            r.bad ? { fieldKey: 'a', ruleId: 'stale', message: 'A 旧错误', order: 1 } : null,
        },
      ],
    })

    const submitDone = controller.submit()
    await vi.waitFor(() => expect(hub.pendingCount.value).toBe(1))

    state.a = 'fixed'
    controller.notifyChange('a')
    // 旧的第一轮结果带着错误回来
    oldA.resolve({ bad: true })

    await vi.waitFor(() => expect(runs).toBeGreaterThanOrEqual(2))
    await submitDone
    // 再等一个微任务让重跑结果提交
    await Promise.resolve()
    await vi.waitFor(() => expect(hub.issues.value).toHaveLength(0))
  })

  it('重新提交使上一轮所有在途结果失效，并重新聚焦摘要由表单侧处理', async () => {
    const first = deferred<{ bad: boolean }>()
    const second = deferred<{ bad: boolean }>()
    let runCount = 0
    const { hub, controller } = makeController({
      build: () => [
        {
          issueId: 'A:err',
          deps: ['a'],
          run: () => {
            runCount += 1
            return runCount === 1 ? first.promise : second.promise
          },
          toIssue: (r) =>
            r.bad ? { fieldKey: 'a', ruleId: 'x', message: `第 ${runCount} 轮错误`, order: 1 } : null,
        },
      ],
    })

    const p1 = controller.submit()
    await vi.waitFor(() => expect(runCount).toBe(1))
    // 用户再次提交（带着未改的数据）→ 新一轮
    const p2 = controller.submit()
    await vi.waitFor(() => expect(runCount).toBe(2))

    first.resolve({ bad: true }) // 第一轮迟到结果
    second.resolve({ bad: true }) // 第二轮结果
    await Promise.all([p1, p2])

    const issues = hub.issues.value
    expect(issues).toHaveLength(1)
    expect(issues[0].message).toBe('第 2 轮错误')
  })

  it('结构变化删除图注时剪掉对应问题，重排不改变 issueId', () => {
    // 直接验证控制器对 specs 的协调：用一个可变 state 模拟删除
    const hub = createErrorHub()
    const state: S & { caps: Array<{ uid: string }> } = { a: '', b: '', caps: [{ uid: 'c1' }, { uid: 'c2' }] }
    const controller = new FormErrorController({
      hub,
      getState: () => state,
      validate: () => [],
      buildAsyncTasks: (s) =>
        s.caps.map((c) => ({
          issueId: `cap:${c.uid}:proof`,
          deps: [`cap:${c.uid}:text`],
          run: async () => ({ bad: true }),
          toIssue: (r: unknown) =>
            (r as { bad: boolean }).bad
              ? { fieldKey: `cap:${c.uid}:text`, ruleId: 'proof', message: `图注 ${c.uid} 有错`, order: 1 }
              : null,
        })),
      rerunDebounceMs: 100_000,
    })

    void controller.submit()
    // 手动让异步任务落地
    return vi.waitFor(() => expect(hub.issues.value.length).toBe(2)).then(() => {
      expect(hub.issues.value.map((i) => i.id).sort()).toEqual(['cap:c1:proof', 'cap:c2:proof'])
      // 删除 c2
      state.caps.splice(1, 1)
      controller.notifyStructureChange()
      expect(hub.issues.value.map((i) => i.id)).toEqual(['cap:c1:proof'])
    })
  })
})
