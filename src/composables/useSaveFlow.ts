import { lab, logReceipt, notify } from '../lab/labStore'

/**
 * 模拟保存接口 + 回执代次防护。
 *
 * 关键设计（对应需求 5）：
 *  - 每次 save 都拿到一个单调递增的 generation；重新开始会 invalidate() 使在途回执作废。
 *  - “迟到回执”场景延迟 6.5s，返回前再用 checkSnapshotStale 判断表单是否已被修改；
 *    任何过期/被取代的回执只写日志、弹提示，绝不调用表单重置或回填。
 *  - 保存失败由实验台开关 nextSaveFails 武装一次，消费后自动复位。
 *  - 表单数据归示例页所有，保存层永远不持有/清空表单。
 */

export type SaveOutcomeStatus = 'ok' | 'failed' | 'stale'

export interface SaveOutcome {
  status: SaveOutcomeStatus
  receiptId?: string
  message?: string
}

export interface SaveRequestOptions {
  scene: string
  /** 迟到结果：更长延迟，且允许通过 checkSnapshotStale 判定旧快照。 */
  late?: boolean
  /** 返回 true 表示发起请求时的表单快照已经被后续编辑/重开改变。 */
  checkSnapshotStale?: () => boolean
}

const NORMAL_DELAY = 850
const LATE_DELAY = 6500

let requestSeq = 0
let generation = 0

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function createSaveController() {
  function invalidate(): void {
    generation += 1
  }

  async function save(_payload: unknown, options: SaveRequestOptions): Promise<SaveOutcome> {
    const token = ++generation
    requestSeq += 1
    const receiptId = `RCP-${Date.now().toString(36).toUpperCase()}-${String(requestSeq).padStart(2, '0')}`

    logReceipt({
      receiptId,
      scene: options.scene,
      status: 'pending',
      message: options.late ? '请求已发出（迟到场景，约 6.5s 后返回）' : '请求已发出，等待模拟响应…',
    })

    await wait(options.late ? LATE_DELAY : NORMAL_DELAY)

    // 重新开始 / 发起了更新的一次保存 → 本次回执彻底过期
    if (token !== generation) {
      logReceipt({
        receiptId,
        scene: options.scene,
        status: 'stale',
        message: '回执到达时已有更新的操作（重新开始或再次提交），已丢弃',
      })
      return { status: 'stale' }
    }

    // 武装的“一次保存失败”
    if (lab.nextSaveFails) {
      lab.nextSaveFails = false
      logReceipt({
        receiptId,
        scene: options.scene,
        status: 'failed',
        message: '模拟服务端错误（HTTP 500）：保存失败，填写内容保留',
      })
      return {
        status: 'failed',
        message: '保存失败：网络或服务暂时不可用（这是实验台注入的一次失败），内容没有丢失，可直接重试。',
      }
    }

    // 迟到回执对应的表单快照已被修改（关弹层、重开、继续编辑）
    if (options.late && options.checkSnapshotStale?.()) {
      logReceipt({
        receiptId,
        scene: options.scene,
        status: 'stale',
        message: '迟到回执对应修改前的快照；当前表单已更新，回执未应用、未清空任何内容',
      })
      notify('收到上一次保存的迟到回执：检测到表单已被修改，回执已忽略，当前填写内容原样保留。', 'warn')
      return { status: 'stale' }
    }

    logReceipt({
      receiptId,
      scene: options.scene,
      status: 'ok',
      message: options.late ? '迟到的成功回执到达（快照仍一致）' : '保存成功，已生成回执',
    })
    return { status: 'ok', receiptId }
  }

  return { save, invalidate }
}

export type SaveController = ReturnType<typeof createSaveController>
