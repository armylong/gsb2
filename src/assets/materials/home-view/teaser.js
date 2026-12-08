export const teaser = {
  title: '本季度复检点位',
  intro: '以下点位按上月定检结论列入复检计划，与巡检图解中的红色节点对应。',
  items: [
    { code: 'K2+760', name: '石鼓渡槽桥', reason: '拱肋节点锈蚀，需复测截面损失' },
    { code: 'K5+340', name: '旧砖窑小桥', reason: '桥面铺装破损，检查铰缝渗水' },
    { code: 'K10+460', name: '老渡口拱桥', reason: '拱圈渗水痕迹扩大' },
    { code: 'K15+560', name: '河湾村便桥', reason: '限载标志缺失，桥面腐朽' },
    { code: 'K18+040', name: '南山公墓桥', reason: '空心板铰缝开裂' },
  ],
};

export function teaserCount() {
  return teaser.items.length;
}
