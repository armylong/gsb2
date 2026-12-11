/** 性能标记：供真实浏览器基准脚本读取“首个输入呈现时间”等指标。
 *  标记全部基于 performance.now()（相对 timeOrigin），只打一次。 */

const fired = new Set<string>();

export function markOnce(name: string): void {
  if (fired.has(name)) return;
  fired.add(name);
  try {
    performance.mark(name);
  } catch {
    /* 旧环境无 PerformanceMark 时忽略，基准脚本另有兜底 */
  }
}

/** 双 rAF：确保标记时浏览器已经完成一次绘制 */
export function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

export const MARKS = {
  firstInput: 'apc:first-input',
  firstText: 'apc:first-text',
  firstTableImage: 'apc:first-table-image',
  workbenchReady: 'apc:workbench-ready',
} as const;
