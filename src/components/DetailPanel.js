// 「用户点明细才用」的组件。
// 首页静态 import 它（提前加载），工具页动态 import 它（按需加载）。
// 内部塞一块占体积的文案和表格，让它在产物里是个有分量的独立 chunk。
const ROWS = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  name: `明细条目-${String(i + 1).padStart(2, '0')}`,
  owner: ['alice', 'bob', 'carol'][i % 3],
  score: ((i * 37) % 100) + 1,
}));

const FILLER = `
明细面板通常承载大段说明文字与表格，真实项目里这种组件体积不小。
如果首屏根本不展示却被静态引入，用户就得为看不见的内容付下载成本，
这正是首屏预算要拦住的情况：预算报告里会看到本 chunk 出现在首页闭包中。
`.repeat(10);

export default class DetailPanel {
  constructor(scene) {
    this.scene = scene;
    this.visible = true;
    this.el = document.createElement('div');
  }

  mount(slot) {
    this.el.innerHTML = `
      <h4>明细面板（来自 ${this.scene}）</h4>
      <table>
        <thead><tr><th>ID</th><th>名称</th><th>负责人</th><th>分值</th></tr></thead>
        <tbody>
          ${ROWS.map((r) => `<tr><td>${r.id}</td><td>${r.name}</td><td>${r.owner}</td><td>${r.score}</td></tr>`).join('')}
        </tbody>
      </table>
      <p class="muted">${FILLER}</p>
    `;
    slot.appendChild(this.el);
  }

  hide() {
    this.visible = false;
    this.el.style.display = 'none';
  }

  toggle() {
    this.visible = !this.visible;
    this.el.style.display = this.visible ? '' : 'none';
  }
}
