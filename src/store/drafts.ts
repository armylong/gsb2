import { reactive, readonly } from 'vue'
import type { DraftDoc } from '../types'

const STORAGE_KEY = 'draft-leave-drill:v1'

interface Seed {
  id: string
  title: string
  saved: string
}

const SEEDS: Seed[] = [
  {
    id: 'a',
    title: '草稿 A · 开场引入',
    saved:
      '这是草稿 A 的已保存版本。\n\n可以在这里写课程开场的引入段落，故意改几个字再尝试离开，观察离开规则如何工作。\n\n把内容完全改回这段原文后再离开，应当不再弹窗、直接放行。'
  },
  {
    id: 'b',
    title: '草稿 B · 练习拆解',
    saved:
      '这是草稿 B 的已保存版本。\n\n用于记录练习步骤的拆解。保存途中再点别的草稿，可以看到“将要去哪”，并且最终只会落实一次离开。\n\n失败模式下点保存，原稿与编辑稿都会保留在弹窗里供核对。'
  },
  {
    id: 'c',
    title: '草稿 C · 收尾总结',
    saved:
      '这是草稿 C 的已保存版本。\n\n在这页发起一个“迟到的保存结果”后立刻切走，等结果回来时它不应该动到新页面的任何内容。\n\n保存成功后刷新浏览器，页面恢复的是已保存版本。'
  }
]

function load(): Record<string, DraftDoc> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, DraftDoc>
      // 种子 id 齐全才信任本地数据，避免演练中结构升级后读坏
      if (SEEDS.every((s) => parsed[s.id] && typeof parsed[s.id].saved === 'string')) {
        return parsed
      }
    }
  } catch {
    // 本地数据损坏时回落到种子，演练数据本身可重建
  }
  const init: Record<string, DraftDoc> = {}
  for (const s of SEEDS) {
    init[s.id] = { id: s.id, title: s.title, saved: s.saved, updatedAt: Date.now() }
  }
  return init
}

const state = reactive<{ docs: Record<string, DraftDoc>; loaded: boolean }>({
  docs: load(),
  loaded: true
})

function persist(): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.docs))
}

export function useDrafts() {
  return {
    state: readonly(state),
    getDraft(id: string): DraftDoc | undefined {
      return state.docs[id]
    },
    list(): DraftDoc[] {
      return SEEDS.map((s) => state.docs[s.id])
    },
    /** 保存成功后落库；刷新恢复的就是这里写入的版本 */
    saveDraft(id: string, content: string): void {
      const doc = state.docs[id]
      if (!doc) return
      doc.saved = content
      doc.updatedAt = Date.now()
      persist()
    },
    resetAll(): void {
      for (const s of SEEDS) {
        state.docs[s.id] = { id: s.id, title: s.title, saved: s.saved, updatedAt: Date.now() }
      }
      persist()
    }
  }
}
