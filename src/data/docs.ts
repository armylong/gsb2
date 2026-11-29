import type {
  EmailDoc,
  InviteCardBlock,
  NoteBlock,
} from '@/engine/types'
import { SAMPLE_IMAGES } from './images'

function noteBlock(overrides: Partial<NoteBlock> & Pick<NoteBlock, 'id'>): NoteBlock {
  return {
    kind: 'note',
    inheritsOuterStyle: true,
    eyebrow: '便签 · 01',
    title: '十月读书会',
    body: '带上最近读到的一本书, 我们交换三句话的书评。',
    inlineBackground: '#fdf3e3',
    image: SAMPLE_IMAGES.noteStamp,
    imageAlt: '读书会便签样图',
    align: 'left',
    ...overrides,
  }
}

/**
 * 便签版型。其中第二块刻意留了一段"自然折行"的替代文案:
 * 它会在窄栏折成多行, 但不会超宽, 用来当正常样板的对照组。
 */
export const noteDoc: EmailDoc = {
  id: 'doc-note',
  variant: 'note',
  outerFontSizePx: 14,
  outerBackground: '#f6efe4',
  blocks: [
    {
      id: 'note-header',
      kind: 'header',
      inheritsOuterStyle: true,
      sender: '社区书店 · 活动组',
      meta: '10 月 18 日 (周六) 14:00',
    },
    noteBlock({
      id: 'note-1',
      eyebrow: '便签 · 01',
      title: '十月读书会',
      body: '带上最近读到的一本书, 我们交换三句话的书评。',
      imageAlt: '读书会便签样图',
    }),
    noteBlock({
      id: 'note-2',
      kind: 'note',
      eyebrow: '便签 · 02',
      title: '新书试读',
      body: '编辑会带来三本未上市的新书, 现场开放试读。',
      inlineBackground: '',
      image: SAMPLE_IMAGES.noteStampAlt,
      imageAlt: '新书试读的样图, 这是一段会自然折成好几行的说明文字',
      align: 'center',
    }),
    {
      id: 'note-3',
      kind: 'note',
      inheritsOuterStyle: false,
      eyebrow: '便签 · 03',
      title: '茶歇安排',
      body: '下午三点在二层露台, 有手冲和当季果酱面包。',
      inlineBackground: '#eaf3ec',
      image: null,
      imageAlt: '',
      align: 'left',
    },
    {
      id: 'note-footer',
      kind: 'footer',
      inheritsOuterStyle: false,
      lines: ['社区书店 · 三层活动区', '本邮件由书店会员系统发出'],
    },
  ],
}

function card(
  overrides: Partial<InviteCardBlock> &
    Pick<InviteCardBlock, 'id' | 'column' | 'fixedWidthPx'>,
): InviteCardBlock {
  return {
    kind: 'invite-card',
    inheritsOuterStyle: true,
    title: '邀请函',
    body: '诚邀您出席年度读者见面会。',
    inlineBackground: '#eef1fb',
    image: SAMPLE_IMAGES.inviteHall,
    imageAlt: '会场样图',
    align: 'left',
    ...overrides,
  }
}

/**
 * 双栏邀请函。两栏各带固定宽度, 窄栏并排时会横向溢出。
 * 右栏的替代文案里有一个不可断的长串 (活动编号+链接), 用来演示
 * "确实超宽" 和 "自然折行" 的区别。
 */
export const inviteDoc: EmailDoc = {
  id: 'doc-invite',
  variant: 'invite',
  outerFontSizePx: 15,
  outerBackground: '#f2f4f9',
  blocks: [
    {
      id: 'invite-header',
      kind: 'header',
      inheritsOuterStyle: true,
      sender: '读者见面会筹备组',
      meta: '报名截止 11 月 2 日',
    },
    card({
      id: 'invite-left',
      column: 1,
      fixedWidthPx: 300,
      title: '主会场',
      body: '下午两点入场, 三层大礼堂。',
      image: SAMPLE_IMAGES.inviteHall,
      imageAlt: '大礼堂会场样图, 门口有指示牌和志愿者引导入座',
    }),
    card({
      id: 'invite-right',
      column: 2,
      fixedWidthPx: 300,
      title: '茶歇区',
      body: '下午三点半, 二层露台。',
      inlineBackground: '',
      image: SAMPLE_IMAGES.inviteTable,
      imageAlt:
        '茶歇区样图, 凭证 RSVP20251188EXHIBITIONHALLENTRANCE 从东侧门入场',
      align: 'right',
    }),
    {
      id: 'invite-footer',
      kind: 'footer',
      inheritsOuterStyle: false,
      lines: ['读者见面会筹备组', '如需改期请回复本邮件'],
    },
  ],
}

/** 带行动按钮的版型。窄栏下按钮文案会先在按钮内换行。 */
export const ctaDoc: EmailDoc = {
  id: 'doc-cta',
  variant: 'cta',
  outerFontSizePx: 16,
  outerBackground: '#f7f4ee',
  blocks: [
    {
      id: 'cta-header',
      kind: 'header',
      inheritsOuterStyle: true,
      sender: '秋季书展',
      meta: '早鸟票 9 折, 本周日结束',
    },
    {
      id: 'cta-hero',
      kind: 'hero',
      inheritsOuterStyle: false,
      image: SAMPLE_IMAGES.heroBanner,
      imageAlt: '秋季书展主视觉, 一排摊位上摆满旧书',
      caption: '秋季书展 · 主视觉',
    },
    {
      id: 'cta-button',
      kind: 'button',
      inheritsOuterStyle: false,
      label: '立即领取早鸟票并查看全部参展书目',
      href: 'https://example.invalid/autumn-bookfair/tickets',
      inlineBackground: '#b4552d',
      textColor: '#ffffff',
      minWidthPx: 320,
      align: 'center',
    },
    {
      id: 'cta-footer',
      kind: 'footer',
      inheritsOuterStyle: false,
      lines: ['秋季书展 · 城市会展中心', '退订请点击邮件底部链接'],
    },
  ],
}

export const SAMPLE_DOCS: EmailDoc[] = [noteDoc, inviteDoc, ctaDoc]

export const VARIANT_LABEL: Record<EmailDoc['variant'], string> = {
  note: '便签',
  invite: '双栏邀请函',
  cta: '行动按钮',
}

export function findDoc(id: string): EmailDoc | undefined {
  return SAMPLE_DOCS.find((doc) => doc.id === id)
}
