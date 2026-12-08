export const foundationNotes = [
  { code: 'S-1', text: '墩台顶面应保持清洁，支座垫石不得有积水与杂物。', weight: 2 },
  { code: 'S-2', text: '伸缩缝应按设计间隙检查，橡胶止水带破损须整条更换。', weight: 3 },
  { code: 'S-3', text: '梁底裂缝宽度超过 0.2 毫米时应记录位置与走向，并安排复测。', weight: 4 },
  { code: 'S-4', text: '钢构件涂层起皮面积超过 5% 时应除锈补涂，并复核螺栓扭矩。', weight: 2 },
  { code: 'S-5', text: '台背回填出现沉降的，应先观测三个月，再决定是否注浆。', weight: 3 },
  { code: 'S-6', text: '限载标志缺失或倒伏的桥梁，应在 24 小时内设置临时标志。', weight: 5 },
];

export function noteWeightTotal() {
  return foundationNotes.reduce((sum, item) => sum + item.weight, 0);
}
