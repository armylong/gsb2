// Hash 路由薄层：解析 / 序列化交给 state.ts 的纯函数，这里只管 history 与事件。

import { ConsoleState, parseHash, serializeHash, ParsedRoute } from './state';

export class HashRouter {
  private onChange: ((route: ParsedRoute) => void) | null = null;

  start(onChange: (route: ParsedRoute) => void): ParsedRoute {
    this.onChange = onChange;
    window.addEventListener('hashchange', this.handleHashChange);
    return parseHash(window.location.hash);
  }

  stop(): void {
    window.removeEventListener('hashchange', this.handleHashChange);
    this.onChange = null;
  }

  private handleHashChange = (): void => {
    this.onChange?.(parseHash(window.location.hash));
  };

  current(): ParsedRoute {
    return parseHash(window.location.hash);
  }

  /** 以 replaceState 镜像状态（筛选输入、选中行等高频变化，不污染历史栈） */
  replaceMirror(state: ConsoleState): void {
    const hash = serializeHash(state);
    if (window.location.hash === hash) return;
    window.history.replaceState(null, '', hash);
  }

  /** 以 location.hash 写入并产生一条历史记录（摘要 <-> 图形 模式切换） */
  pushMirror(state: ConsoleState): void {
    const hash = serializeHash(state);
    if (window.location.hash === hash) return;
    window.location.hash = hash; // 触发 hashchange -> App 统一应用
  }

  /** 外部直接跳到一个稳定标识链接（测试/直达） */
  navigateHash(hash: string): void {
    if (window.location.hash === hash) {
      // 同 hash 也强制重新应用一次（例如测试连续访问相同路由）
      this.onChange?.(parseHash(hash));
    } else {
      window.location.hash = hash;
    }
  }
}
