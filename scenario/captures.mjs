export const ENTRIES = [
  { id: 'home', label: '首页', html: 'index.html' },
  { id: 'materials', label: '材料说明', html: 'materials.html' },
  { id: 'guides', label: '巡检图解', html: 'guides.html' },
];

export const PATHS = [
  {
    id: 'home-load',
    entry: 'home',
    label: '仅打开首页',
    steps: [{ type: 'load' }],
  },
  {
    id: 'home-detail',
    entry: 'home',
    label: '首页 → 打开支座细部图',
    steps: [
      { type: 'load' },
      { type: 'click', selector: '[data-open-detail="structure"]', waitFor: { key: 'detail', value: 'ready', orBroken: true } },
    ],
  },
  {
    id: 'materials-load',
    entry: 'materials',
    label: '仅打开材料说明',
    steps: [{ type: 'load' }],
  },
  {
    id: 'guides-load',
    entry: 'guides',
    label: '仅打开巡检图解',
    steps: [{ type: 'load' }],
  },
  {
    id: 'guides-atlas',
    entry: 'guides',
    label: '巡检图解 → 打开巡检图集',
    steps: [
      { type: 'load' },
      { type: 'click', selector: '#open-atlas', waitFor: { key: 'atlas', value: 'ready', orBroken: true } },
    ],
  },
];

export const VARIANTS = [
  { id: 'broken', label: '坏构建' },
  { id: 'fixed', label: '修好构建' },
];

export function captureId(variant, path) {
  return `${variant}-${path}`;
}

export function captureList() {
  const list = [];
  for (const variant of VARIANTS) {
    for (const path of PATHS) list.push({ id: captureId(variant, path), variant: variant.id, path });
  }
  return list;
}
