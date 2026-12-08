// parts-diagram.js —— 被延后的“零件示意”小模块（真实拆包边界）。
// 自包含：零件数据 + SVG 剖视示意图 + 编号热点 + 清单 + 说明卡交互。
// 三种构建的终态都由本模块渲染，保证终态 DOM/样式完全一致。

export const PARTS = [
  { id: 1, name: '泵体（蜗壳）', spec: 'HT200 ×1', qty: '1 件',
    note: '承压壳体。重点检查蜗壳流道汽蚀与结合面裂纹；结合面平面度 ≤ 0.05 mm，回装时涂密封胶并按对角顺序紧固。' },
  { id: 2, name: '叶轮', spec: '青铜 ×1', qty: '1 件',
    note: '闭式叶轮。检查叶片汽蚀与口环磨损，口环间隙超过 0.30 mm 时更换口环；拆卸锁紧螺母前先确认左旋螺纹。' },
  { id: 3, name: '叶轮锁紧螺母', spec: 'M24 左旋', qty: '1 件',
    note: '左旋螺纹：拆卸时顺时针旋松，回装时逆时针紧固。每次大修建议更换垫圈与防松件，紧固扭矩按工艺卡执行。' },
  { id: 4, name: '机械密封', spec: '集装式 φ45', qty: '1 套',
    note: '动静环端面严禁手摸或磕碰；试运行渗漏应 ≤ 3 滴/min。大修按易损件成套更换，安装前用无尘无纺布清洁轴套。' },
  { id: 5, name: '泵轴', spec: '45# 调质', qty: '1 根',
    note: '检查轴颈磨损、弯曲与键槽；轴的径向跳动 ≤ 0.03 mm。密封位若有划伤或沟槽，应镀铬修复或更换泵轴。' },
  { id: 6, name: '驱动端轴承组件', spec: '6312-2RS', qty: '2 套',
    note: '轴承间隙超过 0.05 mm，或滚道/滚动体有点蚀、异响时更换。热装温度控制在 120 ℃ 以内，禁止直接敲击滚动体。' },
  { id: 7, name: '联轴器弹性块', spec: '梅花式', qty: '1 套',
    note: '回装后径向与轴向对中偏差均 ≤ 0.05 mm；弹性块出现裂纹、永久压痕或硬化时必须更换，并复核对中标记。' },
  { id: 8, name: '法兰垫片组', spec: '耐油缠绕垫', qty: '2 片',
    note: '入口 DN100、出口 DN80 法兰各一片。垫片拆卸后一律换新，禁止重复使用旧垫；紧固按对角分三次达到扭矩。' },
];

const PART_BY_ID = Object.fromEntries(PARTS.map((p) => [p.id, p]));

// 编号徽章位置 (x,y) 与指向零件的引线端点 (ax,ay / lx,ly)
const HOTSPOTS = [
  { id: 1, x: 118, y: 118, lx: 133, ly: 126, ax: 212, ay: 160 },
  { id: 2, x: 474, y: 118, lx: 459, ly: 127, ax: 352, ay: 188 },
  { id: 3, x: 118, y: 336, lx: 134, ly: 328, ax: 276, ay: 240 },
  { id: 4, x: 474, y: 306, lx: 459, ly: 298, ax: 420, ay: 250 },
  { id: 5, x: 566, y: 148, lx: 552, ly: 160, ax: 512, ay: 222 },
  { id: 6, x: 566, y: 338, lx: 552, ly: 326, ax: 506, ay: 262 },
  { id: 7, x: 612, y: 232, lx: 597, ly: 232, ax: 592, ay: 232 },
  { id: 8, x: 50, y: 172, lx: 64, ly: 182, ax: 98, ay: 208 },
];

function bladeGroup(k) {
  return `<g transform="rotate(${k * 60} 290 230)">
    <path d="M 290 214 Q 314 222 324 198" fill="none" stroke="#64748b" stroke-width="5" stroke-linecap="round"/>
  </g>`;
}

function buildSvg() {
  const blades = Array.from({ length: 6 }, (_, k) => bladeGroup(k)).join('');
  const hotspots = HOTSPOTS.map((h) => `
    <g class="hotspot" data-part="${h.id}" role="button" tabindex="0"
       aria-label="零件 ${h.id}：${PART_BY_ID[h.id].name}（点击查看说明）">
      <line class="callout-line" x1="${h.lx}" y1="${h.ly}" x2="${h.ax}" y2="${h.ay}"/>
      <circle cx="${h.x}" cy="${h.y}" r="21" fill="transparent"/>
      <circle class="hit-ring" cx="${h.x}" cy="${h.y}" r="15"/>
      <text class="hit-num" x="${h.x}" y="${h.y + 1}">${h.id}</text>
    </g>`).join('');

  return `
  <svg viewBox="0 0 640 440" xmlns="http://www.w3.org/2000/svg"
       role="img" aria-label="P-203 离心泵泵体总成剖视示意图，含 8 个可点击编号零件">
    <defs>
      <linearGradient id="pp-case" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#dde6f2"/>
        <stop offset="1" stop-color="#b6c3d8"/>
      </linearGradient>
      <linearGradient id="pp-metal" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#eef2f7"/>
        <stop offset="1" stop-color="#c2ccdc"/>
      </linearGradient>
      <marker id="pp-arrow" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
        <path d="M0,0 L8,4 L0,8 Z" fill="#2563eb"/>
      </marker>
    </defs>

    <!-- 底座与支脚 -->
    <rect x="108" y="388" width="500" height="14" rx="3" fill="#94a3b8"/>
    <rect x="150" y="358" width="74" height="32" fill="#aab6c8" stroke="#7c8aa5" stroke-width="1.5"/>
    <rect x="468" y="358" width="74" height="32" fill="#aab6c8" stroke="#7c8aa5" stroke-width="1.5"/>
    <circle cx="172" cy="395" r="3.2" fill="#475569"/>
    <circle cx="202" cy="395" r="3.2" fill="#475569"/>
    <circle cx="490" cy="395" r="3.2" fill="#475569"/>
    <circle cx="520" cy="395" r="3.2" fill="#475569"/>

    <!-- 入口管与入口法兰（左，轴向吸入） -->
    <rect x="24" y="212" width="152" height="36" fill="url(#pp-metal)" stroke="#7c8aa5" stroke-width="2"/>
    <line x1="40" y1="230" x2="86" y2="230" stroke="#2563eb" stroke-width="3" marker-end="url(#pp-arrow)"/>
    <rect x="96" y="196" width="22" height="68" rx="3" fill="#c7d2e2" stroke="#7c8aa5" stroke-width="2"/>
    <circle cx="107" cy="207" r="3.2" fill="#64748b"/>
    <circle cx="107" cy="253" r="3.2" fill="#64748b"/>
    <rect x="119" y="199" width="4" height="62" fill="#f59e0b"/>

    <!-- 蜗壳泵体 -->
    <path d="M 176 230
             C 176 168, 224 128, 286 128
             C 356 128, 410 178, 410 238
             C 410 300, 356 344, 288 344
             C 220 344, 176 300, 176 230 Z"
          fill="url(#pp-case)" stroke="#64748b" stroke-width="2.5"/>
    <path d="M 202 232
             C 204 184, 240 156, 288 156
             C 340 156, 382 196, 382 240
             C 382 288, 340 316, 290 316
             C 240 316, 202 282, 202 232 Z"
          fill="#eef2f7" stroke="#94a3b8" stroke-width="1.6"/>

    <!-- 出口颈与出口法兰（顶部，径向排出） -->
    <rect x="300" y="86" width="58" height="50" fill="url(#pp-case)" stroke="#64748b" stroke-width="2.5"/>
    <rect x="288" y="64" width="82" height="22" rx="3" fill="#c7d2e2" stroke="#7c8aa5" stroke-width="2"/>
    <circle cx="300" cy="75" r="3.2" fill="#64748b"/>
    <circle cx="358" cy="75" r="3.2" fill="#64748b"/>
    <rect x="290" y="86" width="78" height="4" fill="#f59e0b"/>
    <line x1="329" y1="118" x2="329" y2="92" stroke="#2563eb" stroke-width="3" marker-end="url(#pp-arrow)"/>

    <!-- 泵轴 -->
    <rect x="292" y="224" width="296" height="12" rx="6" fill="#9aa7bd" stroke="#64748b" stroke-width="1.5"/>

    <!-- 叶轮 -->
    <circle cx="290" cy="230" r="56" fill="#cbd5e1" stroke="#475569" stroke-width="2.5"/>
    ${blades}
    <circle cx="290" cy="230" r="17" fill="#e2e8f0" stroke="#475569" stroke-width="2"/>
    <polygon points="290,219 299.5,224.5 299.5,235.5 290,241 280.5,235.5 280.5,224.5"
             fill="#f59e0b" stroke="#b45309" stroke-width="1.6"/>

    <!-- 机械密封 -->
    <rect x="392" y="206" width="16" height="48" rx="3" fill="#fbbf24" stroke="#b45309" stroke-width="1.5"/>
    <rect x="408" y="212" width="14" height="36" rx="2" fill="#e2e8f0" stroke="#64748b" stroke-width="1.4"/>
    <line x1="422" y1="210" x2="422" y2="250" stroke="#334155" stroke-width="3"/>

    <!-- 轴承箱与两套轴承 -->
    <path d="M 430 196 L 520 196 L 536 214 L 536 246 L 520 264 L 430 264 Z"
          fill="url(#pp-case)" stroke="#64748b" stroke-width="2"/>
    <rect x="446" y="206" width="20" height="48" rx="4" fill="#e2e8f0" stroke="#475569" stroke-width="1.8"/>
    <circle cx="456" cy="216" r="3" fill="#64748b"/>
    <circle cx="456" cy="230" r="3" fill="#64748b"/>
    <circle cx="456" cy="244" r="3" fill="#64748b"/>
    <rect x="492" y="206" width="20" height="48" rx="4" fill="#e2e8f0" stroke="#475569" stroke-width="1.8"/>
    <circle cx="502" cy="216" r="3" fill="#64748b"/>
    <circle cx="502" cy="230" r="3" fill="#64748b"/>
    <circle cx="502" cy="244" r="3" fill="#64748b"/>

    <!-- 联轴器 -->
    <rect x="548" y="208" width="20" height="44" rx="3" fill="#93c5fd" stroke="#1d4ed8" stroke-width="2"/>
    <rect x="572" y="208" width="20" height="44" rx="3" fill="#bfdbfe" stroke="#1d4ed8" stroke-width="2"/>
    <rect x="567" y="226" width="6" height="8" fill="#1e3a8a"/>

    <!-- 文字标注 -->
    <text x="30" y="292" class="diagram-label">入口 DN100</text>
    <text x="376" y="56" class="diagram-label">出口 DN80</text>
    <text x="150" y="424" class="diagram-note">示意剖面 · 非按比例绘制 · 编号与右侧清单对应</text>

    <!-- 可点击编号热点 -->
    ${hotspots}
  </svg>`;
}

export function initPartsDiagram(slot) {
  if (!slot) return;

  slot.innerHTML = `
    <div class="parts-panel">
      <div class="parts-grid">
        <div class="parts-figure">${buildSvg()}</div>
        <div class="parts-legend">
          <div class="parts-legend-head">
            <strong>零件清单</strong><span>点击编号或行查看说明</span>
          </div>
          <ol class="parts-list">
            ${PARTS.map((p) => `
              <li class="part-row" data-part="${p.id}" role="button" tabindex="0"
                  aria-label="查看零件 ${p.id}：${p.name}">
                <span class="p-no">${p.id}</span>
                <span class="p-name">${p.name}</span>
                <span class="p-spec">${p.spec}</span>
              </li>`).join('')}
          </ol>
        </div>
      </div>
      <div class="part-detail" id="part-detail" hidden aria-live="polite"></div>
    </div>`;

  slot.setAttribute('aria-busy', 'false');

  const detail = slot.querySelector('#part-detail');

  function select(id) {
    const p = PART_BY_ID[id];
    if (!p || !detail) return;
    for (const el of slot.querySelectorAll('[data-part]')) {
      el.classList.toggle('is-active', Number(el.getAttribute('data-part')) === id);
    }
    detail.hidden = false;
    detail.innerHTML =
      `<h3>零件 ${p.id} · ${p.name}</h3>` +
      `<p class="pd-meta">规格：${p.spec} ｜ 数量：${p.qty}</p>` +
      `<p>${p.note}</p>`;
    if (window.__mark) window.__mark('parts:detail-open', { id });
  }

  slot.addEventListener('click', (event) => {
    const hit = event.target.closest ? event.target.closest('[data-part]') : null;
    if (hit) select(Number(hit.getAttribute('data-part')));
  });

  slot.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      const hit = event.target.closest ? event.target.closest('[data-part]') : null;
      if (hit) {
        event.preventDefault();
        select(Number(hit.getAttribute('data-part')));
      }
    }
  });

  if (window.__mark) window.__mark('parts:mounted', { parts: PARTS.length });
}
