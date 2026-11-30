import type { Script, Speaker } from './types'

export const SPEAKERS: Speaker[] = [
  { id: 'sp-lin', name: '林知遥', role: '主讲 · 开场与主线', color: '#e8b45a' },
  { id: 'sp-zhou', name: '周昱辰', role: '对谈 · 案例与收束', color: '#6fb3ff' },
]

/** The v1 draft that is "already selected" for rehearsal. */
export const SAMPLE_SCRIPT: Script = {
  id: 'script-public-lecture-01',
  title: '公开讲座：把时间讲成故事',
  revision: 3,
  updatedAt: '2026-11-28T20:00:00.000Z',
  speakers: SPEAKERS,
  segments: [
    {
      id: 'seg-open',
      speakerId: 'sp-lin',
      title: '开场｜先让大家坐稳',
      cue: '灯光收一半，站定再开口',
      estimatedSeconds: 120,
      advance: 'manual',
      text:
        '各位晚上好，欢迎来到今晚的公开讲座。\n\n在开始之前，我想请大家先做一件小事：把手机调成静音，然后坐得舒服一点。\n\n接下来八十分钟，我们会一起拆解一个问题——我们究竟怎样把一段真实的时间，讲成一个能被记住的故事。',
    },
    {
      id: 'seg-question',
      speakerId: 'sp-lin',
      title: '问题｜时间为什么难讲',
      cue: '举手互动：谁觉得周一眨眼就过',
      estimatedSeconds: 180,
      advance: 'auto',
      text:
        '先问一个问题：有谁觉得，周一到周五眨眼就过去了？\n\n时间本身没有形状，所以我们很难直接描述它。我们记住的从来不是分钟数，而是分钟里发生的事。\n\n这就是今晚的起点：讲时间，其实是在讲注意力的分配。',
    },
    {
      id: 'seg-method',
      speakerId: 'sp-lin',
      title: '方法｜三个时间锚点',
      cue: '白板写下三个词：钩子、坡道、回声',
      estimatedSeconds: 240,
      advance: 'manual',
      text:
        '我把方法压缩成三个锚点。\n\n第一个是钩子：用一个具体的瞬间把听众拉进来。\n\n第二个是坡道：让信息有起伏，不要平铺直叙。\n\n第三个是回声：结尾要回到开头那个瞬间，让故事闭环。',
    },
    {
      id: 'seg-pause',
      speakerId: 'sp-lin',
      title: '停顿｜让第三排也听见',
      cue: '此处留 8 秒安静，不要急着往下',
      estimatedSeconds: 60,
      advance: 'manual',
      text: '（停顿）\n\n我想让这句话停一会儿。\n\n如果你今晚只带走一件事，我希望是这个：好的讲述者，敢于让空气安静。',
    },
    {
      id: 'seg-case',
      speakerId: 'sp-zhou',
      title: '对谈｜一个失败的彩排',
      cue: '换麦，周昱辰上场，先自嘲一句',
      estimatedSeconds: 300,
      advance: 'auto',
      text:
        '谢谢知遥。我来讲一个我自己的失败案例。\n\n去年我准备一场分享，稿子背得滚瓜烂熟，结果上台三分钟就发现：观众在看手机。\n\n后来我复盘，问题不在内容，而在节奏。我把每一分钟都塞满了，没有给对方呼吸的位置。',
    },
    {
      id: 'seg-qa',
      speakerId: 'sp-zhou',
      title: '问答｜把话筒递出去',
      cue: '等工作人员递麦，先点后排',
      estimatedSeconds: 180,
      advance: 'manual',
      text:
        '最后十分钟交给你们。\n\n（等待提问）\n\n如果问题很多，我们优先回答关于“如何练习停顿”的部分，这部分今晚讲得最浅。',
    },
    {
      id: 'seg-close',
      speakerId: 'sp-lin',
      title: '收束｜回到开场那盏灯',
      cue: '灯光回一半，语速放慢',
      estimatedSeconds: 120,
      advance: 'manual',
      text:
        '回到开场那盏灯。\n\n时间不会因为我们讲得好就变慢，但听众会因为我们讲得清楚，而愿意多留一会儿。\n\n谢谢大家，晚安。',
    },
  ],
}

/**
 * A "modified稿" that the editor can save while a rehearsal is in progress.
 * The current paragraph at the time of the demo (案例) has its body rewritten,
 * one new paragraph is inserted, and an estimate is lengthened.
 */
export const SAMPLE_SCRIPT_REVISED: Script = {
  ...SAMPLE_SCRIPT,
  revision: 4,
  updatedAt: '2026-11-28T20:12:00.000Z',
  speakers: [
    { ...SPEAKERS[0] },
    { ...SPEAKERS[1], role: '对谈 · 案例、问答与收束' },
  ],
  segments: [
    ...SAMPLE_SCRIPT.segments.map((segment) => {
      if (segment.id === 'seg-case') {
        return {
          ...segment,
          title: '对谈｜两次失败的彩排',
          cue: '换麦，先讲第一次失败，再讲第二次',
          estimatedSeconds: 360,
          text:
            '谢谢知遥。我来讲两个我自己的失败案例。\n\n去年我准备一场分享，稿子背得滚瓜烂熟，结果上台三分钟就发现：观众在看手机。\n\n第二次我学乖了，留了大量空白，结果冷场了——空白不是越久越好，而是要有回应的设计。\n\n后来我复盘，问题从来不在内容，而在节奏和回声。',
        }
      }
      if (segment.id === 'seg-qa') {
        return { ...segment, estimatedSeconds: 240 }
      }
      return { ...segment }
    }).slice(0, 6),
    {
      id: 'seg-bridge',
      speakerId: 'sp-zhou',
      title: '过渡｜把问题交回给知遥',
      cue: '看向知遥，把话筒递过去',
      estimatedSeconds: 45,
      advance: 'auto',
      text: '在收尾之前，我想把话筒交回给知遥。她还有最后一句想说的话。',
    },
    ...SAMPLE_SCRIPT.segments.slice(6).map((segment) => ({ ...segment })),
  ],
}

export function cloneSample(): Script {
  return {
    ...SAMPLE_SCRIPT,
    speakers: SAMPLE_SCRIPT.speakers.map((s) => ({ ...s })),
    segments: SAMPLE_SCRIPT.segments.map((s) => ({ ...s })),
  }
}
