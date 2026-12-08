export const SITE = {
  name: '青云桥养护中心',
  code: 'QY-07',
  region: '河谷东段',
  updated: '2026-11-30',
};

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === null || val === undefined || val === false) continue;
    if (key === 'class') node.className = val;
    else if (key === 'text') node.textContent = val;
    else if (key === 'html') node.innerHTML = val;
    else if (key.startsWith('on') && typeof val === 'function') node.addEventListener(key.slice(2).toLowerCase(), val);
    else node.setAttribute(key, val);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function mount(target, node) {
  const host = typeof target === 'string' ? document.querySelector(target) : target;
  if (!host) throw new Error(`mount target not found: ${target}`);
  host.replaceChildren(node);
  return node;
}

export function fmtInt(value) {
  return new Intl.NumberFormat('zh-CN').format(value);
}

export function fmtBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

export function navItems() {
  return [
    { id: 'home', label: '首页', href: './index.html' },
    { id: 'materials', label: '材料说明', href: './materials.html' },
    { id: 'guides', label: '巡检图解', href: './guides.html' },
  ];
}

export function pageHeader(active, title, subtitle) {
  return el('header', { class: 'page-head' },
    el('div', { class: 'brand' },
      el('span', { class: 'brand-mark', text: '青' }),
      el('div', {},
        el('strong', { text: SITE.name }),
        el('span', { class: 'brand-sub', text: `${SITE.code} · ${SITE.region} · 资料截至 ${SITE.updated}` }),
      ),
    ),
    el('nav', { class: 'site-nav', 'aria-label': '站点入口' },
      ...navItems().map((it) => el('a', {
        href: it.href,
        class: it.id === active ? 'active' : '',
        'aria-current': it.id === active ? 'page' : null,
      }, it.label)),
    ),
    el('div', { class: 'title-block' },
      el('h1', { text: title }),
      subtitle ? el('p', { class: 'lede', text: subtitle }) : null,
    ),
  );
}

export function footerNote(context) {
  return el('footer', { class: 'page-foot' },
    el('span', { text: `${SITE.name} · 内部维护资料` }),
    el('span', { text: `本页构建上下文：${context}` }),
  );
}
