// 章节数据(仅完整站)。插图为大尺寸 SVG, 只在完整站按章节加载。
import guitarImg from './assets/guitar-anatomy.svg'
import pianoImg from './assets/piano-action.svg'
import windImg from './assets/wind-bore.svg'

export const chapters = [
  {
    path: 'guitar',
    title: '吉他保养',
    image: guitarImg,
    imageAlt: '吉他结构剖面示意图',
    rh: 47,
    sections: [
      '每周用超细纤维布擦拭琴弦与指板, 防止汗渍腐蚀。',
      '长期存放时松半音弦压, 琴盒内放置双向调湿包。',
      '每季度检查琴颈曲度, 必要时用六角扳手微调钢筋。',
    ],
  },
  {
    path: 'piano',
    title: '钢琴调律',
    image: pianoImg,
    imageAlt: '钢琴击弦机结构示意图',
    rh: 52,
    sections: [
      '每年至少调律两次, 换季温湿度剧变后应加调一次。',
      '击弦机呢毡怕潮, 琴内放置防潮管并保持通风。',
      '避免阳光直射与暖气直吹, 远离外墙温差大的位置。',
    ],
  },
  {
    path: 'wind',
    title: '管乐清洁',
    image: windImg,
    imageAlt: '木管内膛结构示意图',
    rh: 38,
    sections: [
      '每次吹奏后用通条布吸净内膛水汽, 防止软木发霉。',
      '按键皮垫每月用吸水纸轻压清洁, 切勿用水冲洗。',
      '木管乐器温差大时先暖管再吹奏, 防止管体开裂。',
    ],
  },
]
