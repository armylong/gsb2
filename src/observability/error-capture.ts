import type { MedCapturedError } from '../types';

/**
 * 浏览器端报错捕获中心：
 *  - 监听 window.error（同步运行时错误）与 unhandledrejection（异步拒绝）
 *  - 统一保存「压缩后的原始堆栈」，供页面展示、复制、导出，
 *    以及离线堆栈还原工具 / 端到端校验脚本读取。
 * 合规版浏览器本身不含 source map，这里保存的就是线上用户实际会上报的压缩堆栈。
 */

const MAX_CAPTURED = 20;
const captured: MedCapturedError[] = [];
let seq = 0;

function scenarioId(): string {
  return typeof __SCENARIO_ID__ === 'string' ? __SCENARIO_ID__ : 'unknown';
}

export function recordError(error: unknown, kind: MedCapturedError['kind']): MedCapturedError {
  const err = error instanceof Error ? error : new Error(String(error));
  const entry: MedCapturedError = {
    id: `ERR-${Date.now().toString(36)}-${(seq++).toString(36)}`,
    at: new Date().toISOString(),
    kind,
    message: err.message,
    // 生产构建下 err.stack 指向压缩产物（如 assets/index-xxxx.js:1:12345）
    stack: err.stack ?? `${err.name}: ${err.message}`,
    href: window.location.href,
    scenarioId: scenarioId(),
  };
  captured.unshift(entry);
  if (captured.length > MAX_CAPTURED) captured.length = MAX_CAPTURED;
  window.dispatchEvent(new CustomEvent('med:error-captured', { detail: entry }));
  return entry;
}

export function getCapturedErrors(): MedCapturedError[] {
  return [...captured];
}

export function clearCapturedErrors(): void {
  captured.length = 0;
  window.dispatchEvent(new CustomEvent('med:error-captured', { detail: null }));
}

let installed = false;

export function installGlobalErrorHandlers(): void {
  if (installed) return;
  installed = true;
  window.addEventListener(
    'error',
    (event) => {
      // 资源加载错误没有 error 对象，单独归类为 resource
      if (event.error instanceof Error) {
        recordError(event.error, 'sync');
      } else if (event.target && (event.target as HTMLElement).tagName) {
        const target = event.target as HTMLElement;
        recordError(
          new Error(`资源加载失败: ${target.tagName} ${(target as HTMLScriptElement).src ?? ''}`),
          'resource',
        );
      }
    },
    true,
  );
  window.addEventListener('unhandledrejection', (event) => {
    recordError(event.reason instanceof Error ? event.reason : new Error(String(event.reason)), 'promise');
  });
}
