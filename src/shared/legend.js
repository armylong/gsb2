// 常用图例模块：被 wind 和 climate 两条路径共同引用 → Rollup 会打成共享 chunk。
// v3 版本会真的修改本文件（新增一级图例），其哈希文件名随之改变。
const LEVELS = [
  { cls: 'l1', label: '无风 / 软风（0–1 级）' },
  { cls: 'l2', label: '轻风（2–3 级）' },
  { cls: 'l3', label: '和风（4–5 级）' },
  { cls: 'l4', label: '强风（6 级以上）' },
];

export function legendHTML() {
  return `
    <section class="card" data-testid="legend">
      <h2>常用图例：风力等级</h2>
      <ul class="legend">
        ${LEVELS.map((l) => `<li><span class="dot ${l.cls}"></span>${l.label}</li>`).join('')}
      </ul>
    </section>
  `;
}
