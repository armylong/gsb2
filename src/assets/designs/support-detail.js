import { el } from '../../shared/util.js';
import { supportSvg } from '../../shared/bridge-svg.js';

export function renderSupportDetail() {
  return el('div', {},
    el('p', { class: 'hint', text: '支座细部示意按常规定检视角绘制；间隙超过 3 毫米须记录并安排复测。' }),
    el('div', { html: supportSvg() }),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', { text: '检查项' }), el('th', { text: '允许偏差' }), el('th', { text: '处理' }))),
      el('tbody', {},
        el('tr', {}, el('td', { text: '支座脱空' }), el('td', { class: 'mono', text: '≤ 3 mm' }), el('td', { text: '楔形钢板调平' })),
        el('tr', {}, el('td', { text: '剪切变形' }), el('td', { class: 'mono', text: '≤ 5 mm' }), el('td', { text: '更换板式橡胶支座' })),
        el('tr', {}, el('td', { text: '垫石积水' }), el('td', { class: 'mono', text: '无积水' }), el('td', { text: '疏通排水孔' })),
      )),
  );
}
