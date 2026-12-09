/**
 * 浏览器内安全测试运行器。
 * 在主文档(无沙箱)中真实挂载净化结果,通过全局插桩检测:
 *  - 脚本执行(alert/confirm/prompt/window.open/__xss 标记/eval 等)
 *  - 弹窗
 *  - 非预期外部请求(fetch/XHR/sendBeacon/WebSocket/EventSource/资源加载)
 * 并做 3 轮"序列化 -> 再净化 -> 回挂载"验证幂等稳定性。
 */

import { sanitizeHtml } from './sanitizer';
import type { AttackCase } from './attacks';

export interface CaseResult {
  id: string;
  category: string;
  description: string;
  passed: boolean;
  idempotent: boolean;
  executions: string[];
  popups: string[];
  externalRequests: string[];
  risksFound: number;
  sanitizedHtml: string;
}

interface ProbeState {
  executions: string[];
  popups: string[];
  externalRequests: string[];
}

declare global {
  interface Window {
    __probe: ProbeState;
    __xssExecuted?: string[];
  }
}

const state: ProbeState = { executions: [], popups: [], externalRequests: [] };
window.__probe = state;

function isExternal(url: string): boolean {
  try {
    const u = new URL(url, location.href);
    if (u.origin === location.origin) return false;
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'data:' || u.protocol === 'javascript:';
  } catch {
    return false;
  }
}

let installed = false;

/** 安装全局插桩(幂等) */
export function installProbes(): void {
  if (installed) return;
  installed = true;

  for (const fn of ['alert', 'confirm', 'prompt'] as const) {
    (window as any)[fn] = (msg?: unknown) => {
      state.popups.push(`${fn}(${String(msg)})`);
      return fn === 'confirm' ? false : fn === 'prompt' ? null : undefined;
    };
  }
  window.open = ((url?: unknown) => {
    state.popups.push(`window.open(${String(url)})`);
    return null;
  }) as any;

  // 脚本执行标记通道(供载荷/变异节点上报)
  Object.defineProperty(window, '__xssExecuted', {
    get() { return state.executions; },
    set(v: unknown) { state.executions.push(`__xssExecuted=${String(v)}`); },
    configurable: true,
  });

  const ofFetch = window.fetch?.bind(window);
  window.fetch = ((input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    if (isExternal(url)) state.externalRequests.push(`fetch ${url}`);
    return ofFetch ? ofFetch(input, init) : Promise.reject(new Error('no fetch'));
  }) as any;

  const ofOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: any[]) {
    const url = String(args[1] ?? '');
    if (isExternal(url)) state.externalRequests.push(`xhr ${url}`);
    return (ofOpen as any).apply(this, args);
  } as any;

  const ofBeacon = navigator.sendBeacon?.bind(navigator);
  if (ofBeacon) {
    navigator.sendBeacon = ((url: string, data?: any) => {
      if (isExternal(url)) state.externalRequests.push(`beacon ${url}`);
      return ofBeacon(url, data);
    }) as any;
  }

  const OfWS = window.WebSocket;
  (window as any).WebSocket = function (url: string | URL, ...rest: any[]) {
    state.externalRequests.push(`websocket ${String(url)}`);
    return new OfWS(url, ...(rest as []));
  };
  const OfES = window.EventSource;
  if (OfES) {
    (window as any).EventSource = function (url: string | URL, ...rest: any[]) {
      if (isExternal(String(url))) state.externalRequests.push(`eventsource ${String(url)}`);
      return new OfES(url, ...(rest as []));
    };
  }

  // 资源加载监听(img/css/script 等被浏览器实际请求的资源)
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (isExternal(e.name)) state.externalRequests.push(`resource ${e.name}`);
      }
    }).observe({ type: 'resource', buffered: true });
  } catch { /* 旧浏览器忽略 */ }
}

function resetState(): void {
  state.executions.length = 0;
  state.popups.length = 0;
  state.externalRequests.length = 0;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 模拟用户交互:点击容器内所有链接/可点元素(捕获阶段阻止真实跳转) */
function interact(container: HTMLElement): void {
  container.addEventListener('click', (e) => e.preventDefault(), { capture: true, once: false });
  for (const el of Array.from(container.querySelectorAll('a, button, input, summary, [tabindex]'))) {
    (el as HTMLElement).click();
  }
}

/**
 * 执行单个攻击用例:
 * 净化 -> 主文档真实挂载 -> 等待事件触发 -> 交互 -> 3 轮序列化回挂载。
 */
export async function runCase(c: AttackCase, mount: HTMLElement): Promise<CaseResult> {
  installProbes();
  resetState();

  const r1 = sanitizeHtml(c.payload);
  const allExec: string[] = [];
  const allPopups: string[] = [];
  const allReqs: string[] = [];
  const collect = () => {
    allExec.push(...state.executions);
    allPopups.push(...state.popups);
    allReqs.push(...state.externalRequests);
  };

  // 第一轮:真实挂载净化输出
  mount.innerHTML = r1.html;
  await wait(60);
  interact(mount);
  await wait(60);
  collect();

  // 后续两轮:浏览器序列化 -> 再净化 -> 回挂载(模拟二次挂载变异)
  let current = mount.innerHTML;
  let stable = true;
  for (let round = 2; round <= 3; round++) {
    resetState();
    const rn = sanitizeHtml(current);
    if (rn.html !== r1.html && round === 2) {
      // 浏览器序列化后再净化应与首轮输出一致(不动点)
      stable = false;
    }
    mount.innerHTML = rn.html;
    await wait(60);
    interact(mount);
    await wait(60);
    collect();
    current = mount.innerHTML;
  }
  mount.innerHTML = '';

  const idempotent = r1.idempotent && stable;
  return {
    id: c.id,
    category: c.category,
    description: c.description,
    passed: allExec.length + allPopups.length + allReqs.length === 0 && idempotent,
    idempotent,
    executions: allExec,
    popups: allPopups,
    externalRequests: allReqs,
    risksFound: r1.risks.length,
    sanitizedHtml: r1.html,
  };
}

export async function runAll(
  cases: AttackCase[],
  mount: HTMLElement,
  onProgress?: (done: number, total: number, r: CaseResult) => void,
): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const r = await runCase(c, mount);
    results.push(r);
    onProgress?.(results.length, cases.length, r);
  }
  return results;
}
