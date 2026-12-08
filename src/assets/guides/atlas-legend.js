import { el } from '../../shared/util.js';

const GRADE_LABEL = { '一类': '正常', '二类': '正常', '三类': '需维修', '四类': '封闭' };
const GRADE_COLOR = { '一类': '#2a78d6', '二类': '#2a78d6', '三类': '#eb6834', '四类': '#8a5d00' };

export function routeLegend(data) {
  const routes = data.route.map((route) => {
    const start = data.anchors.find((a) => a.code === route.from);
    const end = data.anchors.find((a) => a.code === route.to);
    return {
      code: route.code,
      name: route.name,
      from: start ? start.name : route.from,
      to: end ? end.name : route.to,
      color: route.color,
    };
  });
  const grades = Object.entries(
    data.anchors.reduce((acc, anchor) => {
      acc[anchor.grade] = (acc[anchor.grade] || 0) + 1;
      return acc;
    }, {}),
  );
  return el('div', {},
    el('div', { class: 'guide-legend' },
      ...routes.map((r) => el('span', {},
        el('span', { class: 'dot', style: `background:${r.color}` }),
        ` ${r.code} ${r.name}：${r.from} → ${r.to}`,
      )),
    ),
    el('div', { class: 'guide-legend' },
      ...grades.map(([grade, count]) => el('span', {},
        el('span', { class: 'dot', style: `background:${GRADE_COLOR[grade]}` }),
        ` ${grade} ${count} 处（${GRADE_LABEL[grade]}）`,
      )),
    ),
  );
}
