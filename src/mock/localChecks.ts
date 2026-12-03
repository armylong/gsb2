import { delay } from '../error-nav/AsyncGate'

/**
 * 本地模拟的延迟检查（没有真实后端）。
 * 所有函数都返回 Promise 并人为延迟，用于验证「迟到的旧结果不得覆盖新状态」。
 * 换成真实接口时，只需保持同样的输入/输出形状。
 */

export interface CodeCheckResult {
  occupied: boolean
  code: string
}

/** 模拟「展板编号 / 预约码」服务端查重：ZB-2026 被占用，其余放行 */
export async function mockCodeUniqueness(
  code: string,
  delayMs = 900,
  occupiedCodes: readonly string[] = ['ZB-2026'],
): Promise<CodeCheckResult> {
  await delay(delayMs)
  const normalized = code.trim().toUpperCase()
  return { occupied: occupiedCodes.includes(normalized), code: normalized }
}

export interface CaptionProofResult {
  ok: boolean
  hit: string | null
  text: string
}

const PROOF_HITS = ['待定', 'TODO', '占位', 'XXX', 'xxx', '待补'] as const

/** 模拟图注文字校对：命中占位/待定类词即报错 */
export async function mockCaptionProofread(text: string, delayMs = 750): Promise<CaptionProofResult> {
  await delay(delayMs)
  const hit = PROOF_HITS.find((word) => text.includes(word) ?? null) ?? null
  return { ok: hit === null, hit, text }
}
