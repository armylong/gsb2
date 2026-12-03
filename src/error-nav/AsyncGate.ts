/**
 * AsyncGate —— 异步检查的「车道代次」守卫（框架无关）。
 *
 * 每条检查车道(lane，通常等于 issueId 或 fieldKey+rule)维护一个单调递增的
 * token。发起检查时领取新 token；结果回来时只有 token 仍是最新才允许提交。
 * 字段被修改 / 重新提交会让旧 token 失效，迟到的旧结果一律丢弃，
 * 绝不会把旧错误「盖回来」。
 */
export class AsyncGate {
  private tokens = new Map<string, number>()

  /** 使某车道在途结果失效，返回新的当前 token */
  invalidate(lane: string): number {
    const next = (this.tokens.get(lane) ?? 0) + 1
    this.tokens.set(lane, next)
    return next
  }

  currentToken(lane: string): number {
    return this.tokens.get(lane) ?? 0
  }

  isCurrent(lane: string, token: number): boolean {
    return this.tokens.get(lane) === token
  }

  /**
   * 运行一个异步任务：启动即刷新车道 token；任务结束后若 token 已过期，
   * 返回 stale，调用方不得写入问题列表。
   */
  async run<T>(
    lane: string,
    task: () => Promise<T>,
  ): Promise<{ status: 'ok'; value: T; token: number } | { status: 'stale'; token: number }> {
    const token = this.invalidate(lane)
    try {
      const value = await task()
      if (!this.isCurrent(lane, token)) return { status: 'stale', token }
      return { status: 'ok', value, token }
    } catch {
      // 本地模拟/远端检查失败不应炸掉表单；按「无结果」处理，
      // 且只有仍是最新一轮时才允许调用方决定如何提示。
      if (!this.isCurrent(lane, token)) return { status: 'stale', token }
      return { status: 'ok', value: null as unknown as T, token }
    }
  }

  /** 新一轮提交时清空所有车道代次（旧在途结果靠 session 也会被拦） */
  reset(): void {
    this.tokens.clear()
  }
}

/** 可延迟的本地模拟：返回一个在 ms 后 resolve 的 Promise */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
