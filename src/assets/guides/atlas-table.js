export const ATLAS_META = {
  title: '桥梁巡检图解',
  version: '2026.11',
  stations: 16,
  note: '图解点位按巡查路线编号，标注为常规定检点；红色节点表示本季度需复检。',
};

const ANCHORS = [
  { code: 'K0+120', name: '青云河口桥', x: 74, y: 236, span: 96, grade: '一类', focus: '伸缩缝清理' },
  { code: 'K1+480', name: '白鹭湾中桥', x: 168, y: 206, span: 48, grade: '二类', focus: '板底裂缝观测' },
  { code: 'K2+760', name: '石鼓渡槽桥', x: 262, y: 238, span: 120, grade: '三类', focus: '拱肋节点锈蚀' },
  { code: 'K4+020', name: '南塘互通立交', x: 356, y: 176, span: 210, grade: '一类', focus: '支座位移量' },
  { code: 'K5+340', name: '旧砖窑小桥', x: 450, y: 250, span: 28, grade: '三类', focus: '桥面铺装破损' },
  { code: 'K6+600', name: '望江路人行桥', x: 544, y: 214, span: 64, grade: '二类', focus: '栏杆锚固' },
  { code: 'K7+880', name: '柳溪特大桥', x: 638, y: 168, span: 320, grade: '二类', focus: '箱梁腹板裂缝' },
  { code: 'K9+140', name: '加工厂跨线桥', x: 732, y: 198, span: 78, grade: '一类', focus: '组合梁剪力钉' },
  { code: 'K10+460', name: '老渡口拱桥', x: 826, y: 246, span: 42, grade: '三类', focus: '拱圈渗水' },
  { code: 'K11+720', name: '北岭高速分离桥', x: 920, y: 182, span: 150, grade: '二类', focus: '横隔板检查' },
  { code: 'K12+980', name: '果园小桥', x: 1014, y: 254, span: 22, grade: '二类', focus: '护栏缺失' },
  { code: 'K14+240', name: '新城中央通道桥', x: 1108, y: 154, span: 186, grade: '一类', focus: '钢箱梁涂装' },
  { code: 'K15+560', name: '河湾村便桥', x: 260, y: 336, span: 16, grade: '四类', focus: '限载与封闭' },
  { code: 'K16+820', name: '月牙湾大桥', x: 520, y: 330, span: 265, grade: '一类', focus: '主墩沉降' },
  { code: 'K18+040', name: '南山公墓桥', x: 780, y: 340, span: 35, grade: '三类', focus: '空心板铰缝' },
  { code: 'K19+300', name: '环城水系三号桥', x: 1020, y: 326, span: 108, grade: '一类', focus: '桁架节点螺栓' },
];

const ROUTE = [
  { code: 'R-1', name: '河谷主线', from: 'K0+120', to: 'K7+880', color: '#2a78d6' },
  { code: 'R-2', name: '东岸环线', from: 'K9+140', to: 'K14+240', color: '#1baf7a' },
  { code: 'R-3', name: '村道支线', from: 'K15+560', to: 'K19+300', color: '#eb6834' },
];

const CHECKS = [
  { part: '桥面系', items: ['铺装层网裂', '伸缩缝堵塞', '排水口淤积'], cadence: '每月' },
  { part: '上部结构', items: ['梁底裂缝宽度', '预应力锚头', '腹板渗水'], cadence: '每季' },
  { part: '下部结构', items: ['墩身垂直度', '基础冲刷', '支座脱空'], cadence: '每季' },
  { part: '附属设施', items: ['栏杆锚固', '限载标志', '照明线路'], cadence: '每半年' },
];

export function getAtlas() {
  return { meta: ATLAS_META, anchors: ANCHORS, route: ROUTE, checks: CHECKS };
}

export function routePaths() {
  return ROUTE.map((route) => {
    const start = ANCHORS.find((a) => a.code === route.from);
    const end = ANCHORS.find((a) => a.code === route.to);
    if (!start || !end) return '';
    const midY = Math.min(start.y, end.y) + 38;
    return `M ${start.x} ${start.y} C ${start.x + 60} ${midY}, ${end.x - 60} ${midY}, ${end.x} ${end.y}`;
  });
}

export function sumByGrade() {
  return ANCHORS.reduce((acc, anchor) => {
    acc[anchor.grade] = (acc[anchor.grade] || 0) + 1;
    return acc;
  }, {});
}

export function nearestAnchor(x, y) {
  let best = null;
  let bestD = Infinity;
  for (const anchor of ANCHORS) {
    const d = (anchor.x - x) ** 2 + (anchor.y - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = anchor;
    }
  }
  return { anchor: best, distance: Math.sqrt(bestD) };
}

export function focusList() {
  return ANCHORS.filter((a) => a.grade === '三类' || a.grade === '四类')
    .map((a) => `${a.code} ${a.name}：${a.focus}`);
}
