export const sectionNote = '本清单按最近一次常规定检记录整理，供材料计划与巡检排期共用。数值为养护口径，不作结构验算依据。';

export const bridgeList = [
  { id: 'QY-001', name: '青云河口桥', type: '预应力混凝土连续梁', span: 96, built: 2009, condition: 92, daily: 18400, capacity: 32000, next: '2027-03-12', crew: '甲组' },
  { id: 'QY-002', name: '白鹭湾中桥', type: '钢筋混凝土简支梁', span: 48, built: 2003, condition: 78, daily: 9600, capacity: 14000, next: '2026-12-20', crew: '乙组' },
  { id: 'QY-003', name: '石鼓渡槽桥', type: '桁架拱', span: 120, built: 1996, condition: 66, daily: 4200, capacity: 9000, next: '2026-12-11', crew: '丙组' },
  { id: 'QY-004', name: '南塘互通立交', type: '钢箱梁', span: 210, built: 2016, condition: 95, daily: 47600, capacity: 80000, next: '2028-05-08', crew: '甲组' },
  { id: 'QY-005', name: '旧砖窑小桥', type: '装配式板桥', span: 28, built: 1988, condition: 58, daily: 1800, capacity: 4000, next: '2026-12-06', crew: '丁组' },
  { id: 'QY-006', name: '望江路人行桥', type: '钢桁架人行桥', span: 64, built: 2012, condition: 88, daily: 6200, capacity: 12000, next: '2027-07-19', crew: '乙组' },
  { id: 'QY-007', name: '柳溪特大桥', type: '预应力混凝土箱梁', span: 320, built: 2007, condition: 84, daily: 29100, capacity: 55000, next: '2027-01-25', crew: '甲组' },
  { id: 'QY-008', name: '加工厂跨线桥', type: '钢混组合梁', span: 78, built: 2019, condition: 97, daily: 11200, capacity: 30000, next: '2028-09-02', crew: '丙组' },
  { id: 'QY-009', name: '老渡口拱桥', type: '石拱桥', span: 42, built: 1974, condition: 61, daily: 900, capacity: 2500, next: '2026-12-04', crew: '丁组' },
  { id: 'QY-010', name: '北岭高速分离桥', type: '预应力混凝土 T 梁', span: 150, built: 2011, condition: 89, daily: 33800, capacity: 60000, next: '2027-04-16', crew: '乙组' },
  { id: 'QY-011', name: '果园小桥', type: '整体现浇板桥', span: 22, built: 2001, condition: 74, daily: 2100, capacity: 3600, next: '2026-12-28', crew: '丁组' },
  { id: 'QY-012', name: '新城中央通道桥', type: '钢箱梁 + 混凝土墩', span: 186, built: 2020, condition: 98, daily: 40300, capacity: 68000, next: '2028-11-11', crew: '甲组' },
  { id: 'QY-013', name: '河湾村便桥', type: '木结构便桥', span: 16, built: 1993, condition: 46, daily: 260, capacity: 800, next: '2026-12-02', crew: '丁组' },
  { id: 'QY-014', name: '月牙湾大桥', type: '预应力混凝土连续刚构', span: 265, built: 2014, condition: 91, daily: 25300, capacity: 48000, next: '2027-08-30', crew: '丙组' },
  { id: 'QY-015', name: '南山公墓桥', type: '钢筋混凝土空心板', span: 35, built: 1999, condition: 63, daily: 1500, capacity: 3200, next: '2026-12-14', crew: '乙组' },
  { id: 'QY-016', name: '环城水系三号桥', type: '钢桁架 + 正交异性板', span: 108, built: 2018, condition: 93, daily: 16700, capacity: 36000, next: '2027-10-21', crew: '丙组' },
];

export const crews = [
  { id: '甲组', lead: '周工', scope: '大型桥梁主检', equipment: '桥梁检测车、全站仪' },
  { id: '乙组', lead: '何工', scope: '中小桥常规定检', equipment: '回弹仪、裂缝测宽仪' },
  { id: '丙组', lead: '梁工', scope: '钢结构与支座专项', equipment: '超声探伤仪、扭矩扳手' },
  { id: '丁组', lead: '赵工', scope: '老旧桥梁巡查', equipment: '望远镜、简易量具' },
];
