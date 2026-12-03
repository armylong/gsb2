/**
 * 单调递增的轮次守卫：每发起一轮搜索 next() 拿到新轮次号；
 * 异步响应回来时只有 isCurrent(round) 为真才允许提交。
 * 快速改词 / 换页 / 关掉重开都会让旧轮次失效，旧回复只能被丢弃。
 */
export class RoundGuard {
  private currentRound = 0;

  /** 开始新一轮，返回该轮次号。 */
  next(): number {
    this.currentRound += 1;
    return this.currentRound;
  }

  current(): number {
    return this.currentRound;
  }

  isCurrent(round: number): boolean {
    return round === this.currentRound;
  }
}
