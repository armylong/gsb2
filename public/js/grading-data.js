// 尺寸分级标准（分级区数据，随主包加载）
export const GRADES = [
  { grade: '4A', min: 85, max: 90, weight: '≥270g', note: '精品果：果径最大、着色 90% 以上、无瑕疵', tone: '#b91c1c' },
  { grade: '3A', min: 80, max: 84, weight: '240–269g', note: '优选果：果径均匀、着色 80% 以上，允许极轻微果锈', tone: '#c2410c' },
  { grade: '2A', min: 75, max: 79, weight: '200–239g', note: '标准果：商品主力，着色 70% 以上', tone: '#a16207' },
  { grade: '1A', min: 70, max: 74, weight: '170–199g', note: '经济果：着色不均或有细小瑕疵', tone: '#4d7c0f' },
  { grade: '等外', min: 0, max: 69, weight: '<170g', note: '加工果：果径不足或畸形，供榨汁/加工', tone: '#57534e' },
];

export function gradeOf(diameter) {
  return GRADES.find((g) => diameter >= g.min && diameter <= g.max) ?? GRADES[GRADES.length - 1];
}
