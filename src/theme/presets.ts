import type { ThemeDef, TokenValue } from './resolve'

const c = (color: string): TokenValue => ({ kind: 'color', color })
const r = (ref: string): TokenValue => ({ kind: 'ref', ref })

export const BASE_LABELS: Record<string, string> = {
  brand: '品牌色',
  accent: '强调色',
  ink: '墨色',
  paper: '纸色',
  mist: '雾色',
}

export const USAGE_LABELS: Record<string, string> = {
  surface: '页面底色',
  raised: '卡片底色',
  text: '正文',
  'text-dim': '次要文字',
  border: '边框',
  link: '链接',
  'link-hover': '链接悬停',
  'btn-bg': '按钮背景',
  'btn-bg-hover': '按钮悬停背景',
  'btn-text': '按钮文字',
  'hover-bg': '悬停底色',
  'selected-bg': '选中底色',
}

export const presets: ThemeDef[] = [
  {
    id: 'mist',
    name: '雾蓝',
    base: {
      brand: '#3b6fe0',
      accent: '#2f9e8f',
      ink: '#1c2333',
      paper: '#f6f7fb',
      mist: '#e4e8f2',
    },
    usage: {
      surface: r('paper'),
      raised: c('#ffffff'),
      text: r('ink'),
      'text-dim': c('rgba(28, 35, 51, 0.62)'),
      border: c('rgba(28, 35, 51, 0.16)'),
      link: r('brand'),
      'link-hover': r('accent'),
      'btn-bg': r('brand'),
      'btn-bg-hover': c('#2f5cc4'),
      'btn-text': c('#ffffff'),
      'hover-bg': c('rgba(59, 111, 224, 0.10)'),
      'selected-bg': c('rgba(59, 111, 224, 0.18)'),
    },
    overrides: {
      light: {},
      dark: {
        surface: c('#171a23'),
        raised: c('#20242f'),
        text: c('#e8eaf2'),
        'text-dim': c('rgba(232, 234, 242, 0.62)'),
        border: c('rgba(232, 234, 242, 0.18)'),
        'btn-bg-hover': c('#5c86e8'),
        'hover-bg': c('rgba(120, 150, 240, 0.12)'),
        'selected-bg': c('rgba(120, 150, 240, 0.22)'),
      },
    },
  },
  {
    id: 'apricot',
    name: '杏茶',
    base: {
      brand: '#c2603e',
      accent: '#3f7d6b',
      ink: '#2b2118',
      paper: '#faf5ee',
      mist: '#efe3d3',
    },
    usage: {
      surface: r('paper'),
      raised: c('#fffdf9'),
      text: r('ink'),
      'text-dim': c('rgba(43, 33, 24, 0.60)'),
      border: c('rgba(43, 33, 24, 0.16)'),
      link: r('brand'),
      'link-hover': r('accent'),
      'btn-bg': r('brand'),
      'btn-bg-hover': c('#a94e30'),
      'btn-text': c('#ffffff'),
      'hover-bg': c('rgba(194, 96, 62, 0.10)'),
      'selected-bg': c('rgba(194, 96, 62, 0.18)'),
    },
    overrides: {
      light: {},
      dark: {
        surface: c('#211a15'),
        raised: c('#2b231c'),
        text: c('#f2e9df'),
        'text-dim': c('rgba(242, 233, 223, 0.60)'),
        border: c('rgba(242, 233, 223, 0.18)'),
        'btn-bg-hover': c('#d47a56'),
        'hover-bg': c('rgba(212, 122, 86, 0.14)'),
        'selected-bg': c('rgba(212, 122, 86, 0.22)'),
      },
    },
  },
  {
    id: 'moss',
    name: '苔绿',
    base: {
      brand: '#4a7c59',
      accent: '#b08a3e',
      ink: '#1e2620',
      paper: '#f4f7f2',
      mist: '#dde8db',
    },
    usage: {
      surface: r('paper'),
      raised: c('#ffffff'),
      text: r('ink'),
      'text-dim': c('rgba(30, 38, 32, 0.60)'),
      border: c('rgba(30, 38, 32, 0.16)'),
      link: r('brand'),
      'link-hover': r('accent'),
      'btn-bg': r('brand'),
      'btn-bg-hover': c('#3a6547'),
      'btn-text': c('#ffffff'),
      'hover-bg': c('rgba(74, 124, 89, 0.10)'),
      'selected-bg': c('rgba(74, 124, 89, 0.18)'),
    },
    overrides: {
      light: {},
      dark: {
        surface: c('#141a16'),
        raised: c('#1d2620'),
        text: c('#e6efe6'),
        'text-dim': c('rgba(230, 239, 230, 0.60)'),
        border: c('rgba(230, 239, 230, 0.18)'),
        'btn-bg-hover': c('#5f9670'),
        'hover-bg': c('rgba(140, 190, 150, 0.12)'),
        'selected-bg': c('rgba(140, 190, 150, 0.22)'),
      },
    },
  },
]
