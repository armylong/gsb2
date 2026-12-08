export const heroFacts = [
  { label: '在册桥梁', value: '16 座', note: '含 1 座封闭改造' },
  { label: '本季度复检', value: '5 个点位', note: '三级与四级为主' },
  { label: '最近资料更新', value: '2026-11-30', note: '冲刷观察与沉降季报' },
];

export function heroSummary(rows) {
  const total = rows.length;
  const needAttention = rows.filter((r) => r.tone === 'danger' || r.tone === 'muted').length;
  const heavyLoad = rows.filter((r) => parseInt(r.load, 10) >= 70).length;
  return { total, needAttention, heavyLoad };
}
