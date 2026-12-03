/**
 * 页头可选的两条短例文。
 * 第二条《写字课》按默认帖式（每列 12 格 × 每帖 5 列 = 60 槽/帖）
 * 精心安排了标点落在换页处，可用 `npm run check:layout` 核验。
 */
export interface ExampleText {
  id: string
  title: string
  desc: string
  /** 角标提示，例如「换页遇标点」 */
  badge?: string
  text: string
}

export const EXAMPLES: ExampleText[] = [
  {
    id: 'planting-day',
    title: '例文一 · 植树日',
    desc: '两段对话，含引号、句号与 24 / 6 等数字',
    text: [
      '三月十二日，老师带我们去山坡植树。我们班一共领了24棵树苗，每组种6棵。',
      '小明扶着树苗，笑着说：“快来浇水呀！”大家齐声回答：“好！”',
    ].join('\n'),
  },
  {
    id: 'calligraphy-class',
    title: '例文二 · 写字课',
    desc: '单段短文，句号正好在翻帖处',
    badge: '换页遇标点',
    text: '写字课上，老师教我们写“永”字八法。她说：“一笔一画要站稳，横平竖直，字就端正了。”我们照着字帖练了15分钟，每人写了3页，同桌互相检查了2遍。下课前，老师把写得最好的5份作业贴上墙，大家都开心地笑了。',
  },
]

export const DEFAULT_TEXT = EXAMPLES[0].text
