import type { ReadingRules, SourceKind, ThemeKey } from '@/engine/types'

export interface ScenarioWindow {
  source: SourceKind
  bodyWidthPx: number
  baseFontSizePx: number
  theme: ThemeKey
  rules: Partial<ReadingRules>
}

export interface Scenario {
  key: string
  title: string
  docId: string
  /** 一句话说清这个场景想看什么。 */
  intent: string
  /** 进入后默认选中的版块, 方便对照两侧位置。 */
  selectedBlockId: string
  windows: Record<'A' | 'B', ScenarioWindow>
}

/**
 * 内置校样场景。每个场景都对应需求里点名的某一类问题,
 * 选进去之后两侧窗口的条件是完整写死的, 不依赖当前状态。
 */
export const SCENARIOS: Scenario[] = [
  {
    key: 'natural-wrap',
    title: '自然折行 vs 确实超宽',
    docId: 'doc-invite',
    intent:
      '两侧都关了图片: 左栏替代文案自然折行 (可接受), 右栏替代文案里有不可断的长编号, 会真的顶宽。用来分清两种"太长"。',
    selectedBlockId: 'invite-left',
    windows: {
      A: {
        source: 'original',
        bodyWidthPx: 320,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: {
          images: 'hide-active',
          stackColumnsOnNarrow: true,
          narrowMinFontScale: true,
        },
      },
      B: {
        source: 'draft',
        bodyWidthPx: 640,
        baseFontSizePx: 16,
        theme: 'ink',
        rules: {
          images: 'hide-active',
          stackColumnsOnNarrow: false,
        },
      },
    },
  },
  {
    key: 'column-overflow',
    title: '双栏并排横向溢出',
    docId: 'doc-invite',
    intent:
      '窄栏下不堆叠, 两栏各 300px 并排, 右侧顶出窗口; 右窗口更宽, 恰好放得下。',
    selectedBlockId: 'invite-right',
    windows: {
      A: {
        source: 'original',
        bodyWidthPx: 320,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: {
          stackColumnsOnNarrow: false,
          images: 'show',
        },
      },
      B: {
        source: 'original',
        bodyWidthPx: 640,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: {
          stackColumnsOnNarrow: false,
          images: 'show',
        },
      },
    },
  },
  {
    key: 'button-wrap',
    title: '按钮换行',
    docId: 'doc-cta',
    intent:
      '窄栏 + 16px 最低字号, 长按钮文案在按钮内部折行; 宽窗口下保持单行。',
    selectedBlockId: 'cta-button',
    windows: {
      A: {
        source: 'original',
        bodyWidthPx: 320,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: {
          narrowMinFontScale: true,
          trustOuterFontSize: true,
        },
      },
      B: {
        source: 'original',
        bodyWidthPx: 640,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: {
          narrowMinFontScale: true,
          trustOuterFontSize: true,
        },
      },
    },
  },
  {
    key: 'image-off-vanish',
    title: '关闭图片后整块消失',
    docId: 'doc-note',
    intent:
      '右窗口主动关闭图片且不展示替代文案: 纯图片版块会完全消失。这是阅读选择, 核对单里只记为说明, 不算故障。',
    selectedBlockId: 'note-2',
    windows: {
      A: {
        source: 'original',
        bodyWidthPx: 375,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: {
          images: 'hide-active',
          showImageAltWhenHidden: true,
        },
      },
      B: {
        source: 'draft',
        bodyWidthPx: 320,
        baseFontSizePx: 16,
        theme: 'sepia',
        rules: {
          images: 'hide-active',
          showImageAltWhenHidden: false,
        },
      },
    },
  },
  {
    key: 'hidden-block-sync',
    title: '遮罩版块后仍能对上位置',
    docId: 'doc-note',
    intent:
      '把中间一块临时遮罩, 看两个窗口里它原本的位置如何被后面的块接替; 编辑面板仍同时给出两侧的对应位置。',
    selectedBlockId: 'note-2',
    windows: {
      A: {
        source: 'original',
        bodyWidthPx: 320,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: { images: 'hide-active' },
      },
      B: {
        source: 'draft',
        bodyWidthPx: 760,
        baseFontSizePx: 16,
        theme: 'ink',
        rules: { images: 'show' },
      },
    },
  },
  {
    key: 'draft-compare',
    title: '修改稿与原稿对照',
    docId: 'doc-note',
    intent:
      '左窗口显示原稿, 右窗口显示修改稿。改一处替代文案后两窗口各自重排; 撤回后回到原稿排版。',
    selectedBlockId: 'note-2',
    windows: {
      A: {
        source: 'original',
        bodyWidthPx: 320,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: { images: 'hide-active' },
      },
      B: {
        source: 'draft',
        bodyWidthPx: 320,
        baseFontSizePx: 16,
        theme: 'paper',
        rules: { images: 'hide-active' },
      },
    },
  },
]

export type ScenarioKey = string

export function findScenario(key: string): Scenario | undefined {
  return SCENARIOS.find((scenario) => scenario.key === key)
}
