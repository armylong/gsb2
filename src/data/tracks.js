/**
 * 展品 / 语音样例元数据。
 *
 * 这是首屏唯一需要的数据：体积仅几 KB，随 JS chunk 一起加载。
 * 音频文件（public/audio/*.m4a，约 200 KiB/段）不在首屏请求之列——
 * 用户点选曲目后 <audio preload="metadata"> 才发起请求，
 * 波形分析产物则要等「进入编辑」才由 Worker 拉取。
 */
export const TRACKS = [
  {
    id: 'bronze',
    exhibit: '后母戊鼎 · 青铜厅',
    voiceLabel: '普通话 · 婷婷',
    src: './audio/bronze.m4a',
    durationHint: '约 27 秒',
    summary:
      '商代青铜重器，已知最重的古代青铜礼器；摘要讲解重量、年代与鼎身神兽纹饰，共 4 个讲解句。',
  },
  {
    id: 'porcelain',
    exhibit: '永乐青花缠枝莲纹盘 · 瓷器厅',
    voiceLabel: '台湾国语 · 美佳',
    src: './audio/porcelain.m4a',
    durationHint: '约 23 秒',
    summary:
      '明代永乐青花瓷盘，盘心莲花寓意吉祥；摘要涉及苏麻离青钴料与釉面铁锈斑特征，共 4 个讲解句。',
  },
  {
    id: 'papercut',
    exhibit: '陕北报晓雄鸡剪纸 · 民俗厅',
    voiceLabel: '粤语 · 善怡',
    src: './audio/papercut.m4a',
    durationHint: '约 26 秒',
    summary:
      '陕北民间红色剪纸，雄鸡报晓题材；摘要讲「不打草稿、一气呵成」的剪制工艺与窗花习俗，共 4 个讲解句。',
  },
];

export function getTrack(id) {
  return TRACKS.find((t) => t.id === id) || null;
}
