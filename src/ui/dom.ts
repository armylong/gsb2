/** 极简类型安全 DOM 构造辅助（无框架，全部显式节点，便于定位与测试）。 */

export interface ElProps {
  class?: string | string[];
  text?: string | number;
  /** 按钮/输入等元素的 type 属性 */
  type?: string;
  /** 隐藏元素（设置 hidden 属性） */
  hidden?: boolean;
  /** 仅用于仓库内可信的静态 SVG 片段 */
  innerHTML?: string;
  attrs?: Record<string, string | boolean | number | undefined | null>;
  dataset?: Record<string, string>;
  style?: Record<string, string>;
  events?: Record<string, EventListenerOrEventListenerObject>;
  children?: Array<Node | string | null | undefined | false>;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (props.class !== undefined) {
    const classes = Array.isArray(props.class) ? props.class : [props.class];
    node.className = classes.filter(Boolean).join(' ');
  }

  if (props.text !== undefined) node.textContent = String(props.text);
  if (props.type !== undefined) node.setAttribute('type', props.type);
  if (props.hidden) node.setAttribute('hidden', '');
  if (props.innerHTML !== undefined) node.innerHTML = props.innerHTML;

  if (props.attrs) {
    for (const [key, value] of Object.entries(props.attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
  }

  if (props.dataset) {
    for (const [key, value] of Object.entries(props.dataset)) node.dataset[key] = value;
  }

  if (props.style) {
    for (const [key, value] of Object.entries(props.style)) {
      node.style.setProperty(
        key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`),
        value,
      );
    }
  }

  if (props.events) {
    for (const [type, listener] of Object.entries(props.events)) {
      node.addEventListener(type, listener);
    }
  }

  if (props.children) {
    for (const child of props.children) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' || typeof child === 'number'
        ? document.createTextNode(String(child))
        : child);
    }
  }

  return node;
}

export function svgIcon(pathD: string, viewBox = '0 0 24 24'): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
}
