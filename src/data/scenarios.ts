import type { Scenario } from '../lib/types'

export const scenarios: Scenario[] = [
  {
    id: 'narrow',
    name: '窄屏换行',
    hint: '容器 340px，一级标题换行成两行；二级标题的让位随之变大，叠层仍留出正文。',
    key: 'N',
    settings: { docId: 'main', readerWidth: 340, headL1: 64, headL2: 52, guard: true, introOpen: false },
    scrollMainTo: 'p2-1',
    selectHead: 'c2-h1',
  },
  {
    id: 'dual',
    name: '双滚动区',
    hint: '正文和预览区同时可见；选择预览区标题，面板应报告受预览区约束。',
    key: 'D',
    settings: { docId: 'main', readerWidth: null, headL1: 48, headL2: 40, guard: true, introOpen: false, previewOffset: 240 },
    scrollMainTo: 'p3-1',
    scrollPreviewTo: 'v1-2',
    selectHead: 'v1-1-h2',
  },
  {
    id: 'short',
    name: '章节高度不足',
    hint: '短章文档：小节正文只有一两行，吸顶区间几乎为零，标题很快进入退出。',
    key: 'S',
    settings: { docId: 'short', readerWidth: 480, headL1: 40, headL2: 34, guard: true, introOpen: false },
    scrollMainTo: 's2-1',
    selectHead: 's1-2-h2',
  },
]
