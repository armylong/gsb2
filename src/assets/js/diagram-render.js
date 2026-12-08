/*
 * diagram-render.js —— 形态图解 SVG 绘制（图解模块与测量工具共享）
 *
 * 该模块本身也是按需 chunk：只有 diagram.js / measure.js 被动态加载后，
 * 浏览器才会请求本文件。它根据 diagrams.json 中的 template 与标注坐标
 * 生成 600x420 的 SVG，不依赖任何外部图片或框架。
 */

export const VIEW_W = 600;
export const VIEW_H = 420;

/* ---------------- 四种形态模板的底图（坐标与 diagrams.json 标注锚点对应） ---------------- */

function fernArt() {
  const leaflets = [];
  // 沿叶轴自下而上的成对羽片
  const rows = [
    { y: 330, len: 96, w: 26, tone: '#5b9a63' },
    { y: 292, len: 92, w: 25, tone: '#67a86e' },
    { y: 254, len: 84, w: 23, tone: '#67a86e' },
    { y: 216, len: 74, w: 21, tone: '#74b37a' },
    { y: 178, len: 62, w: 19, tone: '#74b37a' },
    { y: 140, len: 50, w: 17, tone: '#82bf87' },
    { y: 104, len: 38, w: 14, tone: '#90cb93' },
    { y: 72, len: 24, w: 11, tone: '#9ed7a1' }
  ];
  for (const r of rows) {
    const cy = r.y;
    // 左羽片：从叶轴 (302, cy) 向左上伸展
    leaflets.push(
      `<path class="d-part d-fill-leaf" d="M302 ${cy} C${302 - r.len * 0.35} ${cy - r.w * 0.5}, ${302 - r.len * 0.8} ${cy - r.w * 0.9}, ${302 - r.len} ${cy - r.w * 0.35} C${302 - r.len * 0.75} ${cy + r.w * 0.25}, ${302 - r.len * 0.3} ${cy + r.w * 0.45}, 302 ${cy + 6} Z" fill="${r.tone}"/>`
    );
    // 右羽片
    leaflets.push(
      `<path class="d-part d-fill-leaf" d="M304 ${cy} C${304 + r.len * 0.35} ${cy - r.w * 0.5}, ${304 + r.len * 0.8} ${cy - r.w * 0.9}, ${304 + r.len} ${cy - r.w * 0.35} C${304 + r.len * 0.75} ${cy + r.w * 0.25}, ${304 + r.len * 0.3} ${cy + r.w * 0.45}, 304 ${cy + 6} Z" fill="${r.tone}"/>`
    );
  }
  // 孢子囊群圆点（集中在中下部羽片背面）
  const sori = [
    [238, 214], [258, 220], [276, 214], [330, 214], [350, 220], [368, 214],
    [246, 252], [268, 258], [286, 252], [322, 252], [344, 258], [362, 252],
    [258, 290], [280, 296], [326, 290], [348, 296]
  ].map(([x, y]) => `<circle class="d-spore" cx="${x}" cy="${y}" r="3.4"/>`).join('');

  return `
    <g class="art-fern">
      <path class="d-part d-stem" stroke-width="4" d="M300 386 C296 310 302 210 306 56"/>
      ${leaflets.join('')}
      ${sori}
      <!-- 根状茎与鳞片冠 -->
      <path class="d-part d-woody" stroke-width="7" d="M258 372 C280 356 322 356 344 372"/>
      <path class="d-part d-woody" stroke-width="2.2" d="M272 366 l-10 16 M288 362 l-4 20 M304 361 l2 21 M320 362 l8 19 M334 366 l12 15"/>
      <g stroke="#8a6a3a" stroke-width="2" stroke-linecap="round">
        <path d="M286 352 l-8 -10 M300 348 l0 -12 M314 352 l8 -10"/>
      </g>
    </g>`;
}

function mossArt() {
  const leaves = [];
  // 低矮藓丛茎
  const stems = [
    { x: 215, top: 286, lean: -6 }, { x: 255, top: 250, lean: 4 },
    { x: 300, top: 238, lean: 0 }, { x: 345, top: 252, lean: -4 }, { x: 385, top: 290, lean: 6 }
  ];
  for (const s of stems) {
    leaves.push(`<path class="d-part d-stem" stroke-width="3" d="M${s.x} 372 C${s.x + s.lean} 340 ${s.x + s.lean} ${s.top + 40} ${s.x + s.lean} ${s.top}"/>`);
    for (let i = 0; i < 6; i++) {
      const y = 360 - i * 20;
      const sx = s.x + s.lean * ((372 - y) / (372 - s.top));
      leaves.push(`<path class="d-part d-fill-leaf-light" stroke-width="1.6" d="M${sx} ${y} l-13 -8 M${sx} ${y - 6} l13 -8"/>`);
    }
  }
  // 羽状分枝（大灰藓式）
  const frond = (x0, y0, x1, y1, dir) => {
    let out = `<path class="d-part d-stem" stroke-width="2.6" d="M${x0} ${y0} C${(x0 + x1) / 2} ${y0 - 30} ${x1} ${y1 + 20} ${x1} ${y1}"/>`;
    for (let i = 1; i <= 7; i++) {
      const t = i / 8;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t - Math.sin(t * Math.PI) * 18;
      out += `<path class="d-part d-fill-leaf" stroke-width="1.4" d="M${x} ${y} q${dir * 16} -2 ${dir * 22} -14 q${-dir * 8} 6 ${-dir * 22} 14 Z"/>`;
    }
    return out;
  };
  leaves.push(frond(250, 330, 232, 196, -1));
  leaves.push(frond(330, 320, 366, 128, 1));
  leaves.push(frond(300, 330, 300, 210, 1));
  // 蒴柄 + 孢蒴
  const sporos = [
    { bx: 270, by: 96, cx: 262, cy: 66, rot: -18 },
    { bx: 352, by: 86, cx: 360, cy: 56, rot: 16 },
    { bx: 300, by: 70, cx: 300, cy: 40, rot: 0 }
  ];
  for (const sp of sporos) {
    leaves.push(`<path class="d-part d-woody" stroke-width="2.4" d="M300 372 C${(300 + sp.bx) / 2} 260 ${sp.bx - 10} ${sp.by + 60} ${sp.bx} ${sp.by}"/>`);
    leaves.push(
      `<g transform="translate(${sp.bx} ${sp.by}) rotate(${sp.rot})">
        <path class="d-organ" d="M0 0 C-11 -3 -15 -15 -9 -23 C-2 -29 10 -25 11 -15 C11 -8 7 -2 0 0 Z"/>
        <path class="d-part d-woody" stroke-width="1.4" d="M-6 -22 l3 -7 M2 -24 l1 -8 M8 -20 l5 -6"/>
      </g>`
    );
  }
  // 金发藓式粗茎与四棱孢蒴（锚点 300,320 / 330,180 附近）
  leaves.push(`<path class="d-part d-stem" stroke-width="5" d="M330 372 C330 320 330 250 330 196"/>`);
  for (let i = 0; i < 8; i++) {
    const y = 350 - i * 19;
    leaves.push(`<path class="d-part d-fill-leaf" stroke-width="1.5" d="M330 ${y} l-16 -12 M330 ${y} l16 -12"/>`);
  }
  leaves.push(`<rect class="d-organ" x="322" y="160" width="16" height="26" rx="4" transform="rotate(6 330 173)"/>`);
  return `<g class="art-moss">${leaves.join('')}
    <path class="d-part" stroke="#7fae6a" stroke-width="10" stroke-linecap="round" d="M170 378 C240 360 360 360 430 378"/>
  </g>`;
}

function coniferArt() {
  const needles = (x, y, angles, len = 34) =>
    angles.map((a) => {
      const rad = (a * Math.PI) / 180;
      const x2 = x + Math.cos(rad) * len;
      const y2 = y + Math.sin(rad) * len;
      return `<path class="d-part" stroke="#275c46" stroke-width="2.6" d="M${x} ${y} L${x2.toFixed(1)} ${y2.toFixed(1)}"/>`;
    }).join('');

  const cone = (cx, cy, rx, ry, rot = 0) => `
    <g transform="translate(${cx} ${cy}) rotate(${rot})">
      <ellipse class="d-organ" cx="0" cy="0" rx="${rx}" ry="${ry}" fill="#9c6b35"/>
      <g class="d-part d-woody" stroke-width="1.5">
        <path d="M${-rx * 0.7} ${-ry * 0.55} Q0 ${-ry * 0.25} ${rx * 0.7} ${-ry * 0.55}"/>
        <path d="M${-rx * 0.9} ${-ry * 0.15} Q0 ${ry * 0.2} ${rx * 0.9} ${-ry * 0.15}"/>
        <path d="M${-rx * 0.9} ${ry * 0.25} Q0 ${ry * 0.6} ${rx * 0.9} ${ry * 0.25}"/>
        <path d="M${-rx * 0.6} ${ry * 0.62} Q0 ${ry * 0.85} ${rx * 0.6} ${ry * 0.62}"/>
        <path d="M0 ${-ry} L0 ${ry}"/>
      </g>
    </g>`;

  return `
  <g class="art-conifer">
    <!-- 主枝 -->
    <path class="d-part d-woody" stroke-width="9" d="M110 340 C200 290 300 230 470 108"/>
    <path class="d-part d-woody" stroke-width="4.5" d="M250 262 C240 220 232 196 214 172"/>
    <path class="d-part d-woody" stroke-width="4.5" d="M360 196 C372 160 388 140 410 124"/>
    <path class="d-part d-woody" stroke-width="4" d="M330 214 C322 186 312 168 296 152"/>
    <!-- 底部斑驳树皮主干（白皮松锚点 300,350） -->
    <path class="d-part d-woody" stroke-width="16" d="M270 400 C286 372 314 372 330 400"/>
    <path d="M278 392 q10 -14 22 -2 q-10 10 -22 2 Z" fill="#e8e2d2" stroke="#6b4a2b" stroke-width="1.4"/>
    <path d="M306 396 q10 -12 20 -2 q-8 10 -20 2 Z" fill="#d9c9a8" stroke="#6b4a2b" stroke-width="1.4"/>
    <!-- 针叶束：锚点 (360,120) -->
    ${needles(360, 128, [-160, -128, -96, -64], 40)}
    <rect x="354" y="124" width="12" height="6" rx="2.5" fill="#8a6a3a" transform="rotate(-32 360 127)"/>
    <!-- 锚点 (330,168) 叶鞘束 -->
    ${needles(330, 172, [-170, -140, -110, -80], 32)}
    <rect x="324" y="168" width="11" height="5" rx="2" fill="#8a6a3a" transform="rotate(-20 330 170)"/>
    ${needles(410, 128, [-150, -118, -86], 34)}
    ${needles(470, 108, [-140, -105, -70], 30)}
    ${needles(296, 156, [-160, -125, -90], 28)}
    ${needles(214, 176, [-170, -135, -100], 30)}
    <!-- 侧柏式扁平鳞叶枝（锚点 262,190 与 350,140） -->
    <g stroke="#2f6b3f" stroke-width="2" fill="#7fb063">
      <path d="M214 172 C230 180 246 186 262 190" fill="none"/>
      ${[0, 1, 2, 3, 4].map((i) => {
        const x = 220 + i * 10, y = 176 + i * 3.4;
        return `<ellipse cx="${x - 5}" cy="${y - 5}" rx="7" ry="3.4" transform="rotate(-28 ${x - 5} ${y - 5})"/>
                <ellipse cx="${x + 6}" cy="${y - 3}" rx="7" ry="3.4" transform="rotate(24 ${x + 6} ${y - 3})"/>`;
      }).join('')}
      <path d="M360 150 C372 146 388 142 402 138" fill="none"/>
      ${[0, 1, 2, 3].map((i) => {
        const x = 366 + i * 10, y = 148 - i * 2.6;
        return `<ellipse cx="${x - 5}" cy="${y - 4}" rx="6.5" ry="3" transform="rotate(-24 ${x - 5} ${y - 4})"/>
                <ellipse cx="${x + 6}" cy="${y - 2}" rx="6.5" ry="3" transform="rotate(20 ${x + 6} ${y - 2})"/>`;
      }).join('')}
    </g>
    <!-- 球果：锚点 (250,240) 与 (330,300) -->
    ${cone(250, 246, 20, 27, -12)}
    <path class="d-part d-woody" stroke-width="2.6" d="M258 222 C256 214 254 208 250 202"/>
    ${cone(330, 306, 17, 23, 8)}
    ${cone(196, 200, 10, 13, -6)}
  </g>`;
}

function orchidArt() {
  return `
  <g class="art-orchid">
    <!-- 基生叶（锚点 220,340） -->
    <path class="d-part d-fill-leaf" d="M300 392 C262 372 232 352 214 318 C252 330 284 356 300 392 Z"/>
    <path class="d-part d-fill-leaf-light" d="M300 392 C338 372 368 352 386 318 C348 330 316 356 300 392 Z"/>
    <path class="d-part d-stem" stroke-width="3" d="M300 392 C298 360 298 330 300 300"/>
    <!-- 石斛式具节茎（锚点 210,300） -->
    <path class="d-part d-stem" stroke-width="6" d="M208 392 C206 360 208 330 210 296"/>
    ${[372, 348, 324, 304].map((y) => `<path class="d-part d-woody" stroke-width="2" d="M201 ${y} q9 5 18 0"/>`).join('')}
    <path class="d-part d-fill-leaf" d="M210 330 C188 322 176 306 172 288 C194 296 208 312 210 330 Z"/>
    <!-- 天麻式腐生花茎与总状花序（锚点 286,240 / 330,130 / 块茎 300,360） -->
    <path class="d-part" stroke="#a9824f" stroke-width="5" d="M300 372 C292 320 286 280 288 240 C292 200 310 160 330 128"/>
    <ellipse class="d-organ" cx="300" cy="372" rx="26" ry="16" fill="#c8a06a" stroke="#6e4f24" stroke-width="2"/>
    ${[
      [330, 128, -10], [318, 158, 14], [306, 190, -8], [296, 222, 12]
    ].map(([x, y, r]) => `
      <g transform="translate(${x} ${y}) rotate(${r})">
        <ellipse class="d-petal" cx="0" cy="-8" rx="6" ry="11"/>
        <ellipse class="d-petal" cx="-8" cy="0" rx="5" ry="9" transform="rotate(-35 -8 0)"/>
        <ellipse class="d-petal" cx="8" cy="0" rx="5" ry="9" transform="rotate(35 8 0)"/>
        <path class="d-lip" d="M0 2 C-6 4 -7 12 0 15 C7 12 6 4 0 2 Z"/>
      </g>`).join('')}
    <!-- 主花：春兰/石斛典型结构（中心约 300,205；唇瓣锚点 300,250；合蕊柱 286,196；萼片 330,150） -->
    <g transform="translate(300 205)">
      <ellipse class="d-petal" cx="0" cy="-52" rx="15" ry="30"/>
      <ellipse class="d-petal" cx="-38" cy="-18" rx="15" ry="28" transform="rotate(-42 -38 -18)"/>
      <ellipse class="d-petal" cx="38" cy="-18" rx="15" ry="28" transform="rotate(42 38 -18)"/>
      <ellipse class="d-petal" cx="-26" cy="20" rx="13" ry="24" transform="rotate(24 -26 20)"/>
      <ellipse class="d-petal" cx="26" cy="20" rx="13" ry="24" transform="rotate(-24 26 20)"/>
      <!-- 唇瓣 -->
      <path class="d-lip" d="M0 12 C-20 16 -24 42 -10 52 C-4 57 4 57 10 52 C24 42 20 16 0 12 Z"/>
      <g fill="#7d3560" stroke="none">
        <circle cx="-6" cy="32" r="3"/><circle cx="5" cy="30" r="2.6"/><circle cx="0" cy="41" r="3"/>
        <circle cx="-8" cy="44" r="2.2"/><circle cx="8" cy="44" r="2.2"/>
      </g>
      <!-- 合蕊柱 -->
      <ellipse class="d-column" cx="-14" cy="-9" rx="7" ry="12" transform="rotate(-12 -14 -9)"/>
      <circle cx="-16" cy="-19" r="4" fill="#e8c878" stroke="#8a6a2b" stroke-width="1.4"/>
    </g>
  </g>`;
}

const DRAWERS = { fern: fernArt, moss: mossArt, conifer: coniferArt, orchid: orchidArt };

/** 生成完整图解 SVG 的 markup 字符串。 */
export function diagramSvgMarkup(diagram, options = {}) {
  const { className = 'diagram-svg', annotations = true } = options;
  const drawer = DRAWERS[diagram.template] || fernArt;
  const annoMarkup = annotations
    ? diagram.annotations.map((a) => {
        const anchorStart = a.x >= a.ax;
        const textAnchor = anchorStart ? 'start' : 'end';
        const labelX = a.x;
        return `
        <g class="anno-group" data-anno-id="${a.id}">
          <line class="anno-line" x1="${a.x}" y1="${a.y}" x2="${a.ax}" y2="${a.ay}"/>
          <circle class="anno-dot" cx="${a.ax}" cy="${a.ay}" r="4.5"/>
          <text class="anno-label" x="${labelX}" y="${a.y}" text-anchor="${textAnchor}" dominant-baseline="middle" data-anno-id="${a.id}">${a.label}</text>
        </g>`;
      }).join('')
    : '';
  return `
  <svg xmlns="http://www.w3.org/2000/svg" class="${className}" viewBox="0 0 ${VIEW_W} ${VIEW_H}"
       role="img" aria-label="${diagram.title}">
    <rect x="0" y="0" width="${VIEW_W}" height="${VIEW_H}" fill="#fdfcf8"/>
    ${drawer()}
    ${annoMarkup}
  </svg>`;
}

/** 把浏览器事件的客户端坐标换算为 SVG 用户坐标。 */
export function toSvgPoint(svg, event) {
  const pt = new DOMPoint(event.clientX, event.clientY);
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const p = pt.matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}
