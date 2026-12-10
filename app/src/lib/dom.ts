/**
 * 安全 DOM 构造工具：
 *  - 所有动态文本一律走 textContent / createTextNode，杜绝 innerHTML 注入面；
 *  - 事件通过 addEventListener 绑定（无内联事件属性）；
 *  - 不提供任何 eval / Function / 字符串定时器能力。
 */

export type DomChild = Node | string | null | undefined | false;

export interface ElementAttrs {
  class?: string;
  className?: string;
  text?: string;
  dataset?: Record<string, string>;
  [key: string]: unknown;
}

/** 创建元素并安全设置属性 / 事件 / 子节点。 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: ElementAttrs & Record<string, unknown> = {},
  children: DomChild[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class' || key === 'className') {
      node.className = String(value);
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'dataset' && typeof value === 'object' && value !== null) {
      Object.assign(node.dataset, value as Record<string, string>);
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** 清空容器。 */
export function clearNode(node: Element): void {
  node.replaceChildren();
}

/** 日期戳用于导出文件名。 */
export function dateStamp(d: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
