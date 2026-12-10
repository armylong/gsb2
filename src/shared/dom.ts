/**
 * DOM / 编码小工具：安全转义是加固模板渲染的核心防线之一。
 */

/** HTML 特殊字符转义（& < > " ' 以及反引号），输出可安全插入 innerHTML */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

/**
 * 安全解码查询组件：先把 '+' 还原为空格，再 decodeURIComponent；
 * 遇到畸形百分号编码时回退为原始字符串（随后由键名/值校验拒绝或无害化）。
 */
export function safeDecodeComponent(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
}

/** 创建元素的快捷方式 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | EventListener> = {},
  children: Array<Node | string> = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (v === true) {
      el.setAttribute(k, '');
    } else if (v !== false && v != null) {
      el.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

/** 从对象中按白名单挑字段（防止把 role 等越权字段带入状态） */
export function pickWhitelist<T extends object, K extends keyof T>(obj: unknown, keys: K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  if (typeof obj !== 'object' || obj === null) return out;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(rec, String(k))) {
      (out as Record<string, unknown>)[String(k)] = rec[String(k)];
    }
  }
  return out;
}
