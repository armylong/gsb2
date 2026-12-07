/**
 * 假保存服务：用定时器模拟慢回 / 失败 / 成功三种结果。
 * 不接触网络，结果模式由演练面板（fakeSave 模块状态）控制。
 */

export type SaveMode = 'success' | 'slow' | 'fail'

export interface SaveResult {
  ok: boolean
  reason?: string
}

export interface SaveRequest {
  /** 用于迟到结果核对的令牌：一次保存一个 token */
  token: number
  /** 发起保存时所在的编辑器会话 id，用来证明迟到结果不会落到新页 */
  sessionId: number
  draftId: string
  content: string
}

let tokenSeq = 1

function delayFor(mode: SaveMode): number {
  // slow：明显能感知的慢回，方便在保存途中再点一次去别处
  return mode === 'slow' ? 2400 : mode === 'fail' ? 600 : 700
}

/** 当前演练模式，由 drill 面板切换（见 store/leaveGuard.ts 持有的引用） */
let currentMode: SaveMode = 'success'

export function setSaveMode(mode: SaveMode): void {
  currentMode = mode
}

export function nextToken(): number {
  return tokenSeq++
}

function doSave(modeOverride: SaveMode | undefined, extraDelay: number): Promise<SaveResult> {
  const mode = modeOverride ?? currentMode
  return new Promise<SaveResult>((resolve) => {
    setTimeout(() => {
      if (mode === 'fail') {
        resolve({ ok: false, reason: '模拟服务端返回 500（演练失败模式）' })
      } else {
        resolve({ ok: true })
      }
    }, delayFor(mode) + extraDelay)
  })
}

/** 正常发起一次假保存（req 仅用于携带对账信息，定时器本身不依赖它） */
export function fakeSave(_req: SaveRequest): Promise<SaveResult> {
  return doSave(undefined, 0)
}

/**
 * 演练用：注入一个“迟到的保存结果”。
 * 即使现在已经切到别的草稿，这个结果回来时也必须被会话校验挡下。
 */
export function injectOrphanResult(_req: SaveRequest): Promise<SaveResult> {
  return doSave('success', 1500)
}
