/**
 * popstate 探针的 TS 薄封装。
 *
 * 真正的监听由 index.html 引入的 pop-spy-bootstrap.js（经典脚本）在所有
 * ES 模块之前同步注册，保证先于 vue-router 触发。这里只提供类型安全的访问层，
 * 状态本体挂在 window.__POP_SPY__ 上，刷新页面也会随经典脚本重新初始化。
 */

export interface PopInfo {
  kind: 'pop'
  /** 目标历史位置（pop 后 history.state.position） */
  position: number
  /** 本次 pop 的前进/后退步数（负为后退，正为前进） */
  delta: number
  fullPath: string
}

interface PopSpyBridge {
  take(): PopInfo | null
  stash(info: PopInfo): void
  position(): number
}

declare global {
  interface Window {
    __POP_SPY__: PopSpyBridge
  }
}

function bridge(): PopSpyBridge {
  return window.__POP_SPY__
}

export function bindPopSpy(): void {
  // 监听已在经典脚本里绑定；保留函数以表达接线意图并做存在性校验
  if (!window.__POP_SPY__) {
    throw new Error('pop-spy-bootstrap.js 未在模块之前加载，popstate 探针不可用')
  }
}

/** 读取并清空一次 pop 标记；非 pop 导航返回 null */
export function takePopInfo(): PopInfo | null {
  return bridge().take()
}

/**
 * 守卫拦下一次 pop 后会先 takePopInfo() 取走标记；等用户选择丢弃/保存后
 * 真正落实离开（二次进入 beforeEach）时，把标记放回，守卫才知道要走
 * router.go(delta) 而不是 router.push，历史位置才能对上。
 */
export function stashPopInfo(info: PopInfo): void {
  bridge().stash(info)
}

/** 当前簿记的 history 位置，供 afterEach 兜底读取 */
export function currentSpyPosition(): number {
  return bridge().position()
}
