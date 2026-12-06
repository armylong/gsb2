/**
 * 两套「慢回复」建议源的模拟实现。
 *
 * - catalogProvider：内置常用教具词库（含同义名检索，命中即带 canonicalId）
 * - poolProvider：教研组别名沉淀库（第二套数据源，延迟更长，可单独模拟故障）
 *
 * 真实项目里把 search 换成 fetch 即可；组件只依赖 SuggestionProvider 接口，
 * 并用请求序号丢弃过期回复，因此快速切换输入不会让旧结果覆盖新结果。
 */

import {
  ALIAS_POOL,
  CATALOG,
  normalizeKey,
  type CatalogItem,
} from '../data/teachingAids'

export interface Suggestion {
  /** 列表内唯一 key */
  key: string
  /** 建议词本身：选中后作为标签文字 */
  label: string
  /** 若能对应内置规范项，带上 canonicalId / canonicalName 做归并去重 */
  canonicalId?: string
  canonicalName?: string
  /** 来源标识 */
  sourceId: string
  sourceName: string
  /** 副标题：解释为什么推荐 / 对应哪个规范项 */
  detail: string
  /** 匹配方式，用于小标记 */
  matchKind: 'canonical' | 'synonym' | 'pool' | 'custom'
}

export interface SuggestionProvider {
  id: string
  name: string
  /** 给演示页展示的说明 */
  blurb: string
  /** 模拟延迟区间（毫秒） */
  latency: [number, number]
  search(query: string): Promise<Suggestion[]>
  /** 演示用：开关模拟故障 */
  setFailure(fail: boolean): void
  isFailing(): boolean
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pickLatency([min, max]: [number, number]): number {
  return min + Math.random() * (max - min)
}

function rankScore(text: string, query: string): number {
  const t = normalizeKey(text)
  const q = normalizeKey(query)
  if (!q) return 0
  if (t === q) return 0
  if (t.startsWith(q)) return 1
  if (t.includes(q)) return 2
  return 3
}

/** 套装一：内置教具词库，规范名 + 全部同义名参与检索 */
class CatalogSuggestionProvider implements SuggestionProvider {
  readonly id = 'catalog'
  readonly name = '常用教具词库'
  readonly blurb = '内置规范名与同义名，搜到的同义词会归并到同一教具项'
  readonly latency: [number, number] = [380, 950]
  private failing = false

  setFailure(fail: boolean): void {
    this.failing = fail
  }
  isFailing(): boolean {
    return this.failing
  }

  async search(query: string): Promise<Suggestion[]> {
    await wait(pickLatency(this.latency))
    if (this.failing) {
      throw new Error(`「${this.name}」暂时连不上（已开启故障模拟），请稍后重试；已添加的标签不受影响`)
    }

    const q = query.trim()
    if (!q) {
      // 空输入时给一组常用推荐，方便不打字也能选
      return CATALOG.slice(0, 8).map((item) => this.toSuggestion(item, item.name, 'canonical', '常用规范名'))
    }

    const results: Suggestion[] = []
    const seenLabels = new Set<string>()
    const push = (item: CatalogItem, word: string, kind: Suggestion['matchKind'], relation: string) => {
      const labelKey = normalizeKey(word)
      if (seenLabels.has(labelKey)) return
      seenLabels.add(labelKey)
      results.push({
        key: `${this.id}-${item.id}-${labelKey}`,
        label: word,
        canonicalId: item.id,
        canonicalName: item.name,
        sourceId: this.id,
        sourceName: this.name,
        detail: `${relation} · ${item.category}`,
        matchKind: kind,
      })
    }

    for (const item of CATALOG) {
      if (rankScore(item.name, q) <= 2) {
        push(item, item.name, 'canonical', '规范名')
      }
      for (const alias of item.aliases) {
        if (rankScore(alias, q) <= 2) {
          push(item, alias, 'synonym', `同义名 → ${item.name}`)
        }
      }
    }

    return results
      .sort((a, b) => rankScore(a.label, q) - rankScore(b.label, q) || a.label.length - b.label.length)
      .slice(0, 9)
  }

  private toSuggestion(
    item: CatalogItem,
    word: string,
    kind: Suggestion['matchKind'],
    relation: string,
  ): Suggestion {
    return {
      key: `${this.id}-${item.id}-${normalizeKey(word)}`,
      label: word,
      canonicalId: item.id,
      canonicalName: item.name,
      sourceId: this.id,
      sourceName: this.name,
      detail: `${relation} · ${item.category}`,
      matchKind: kind,
    }
  }
}

/** 套装二：教研组别名沉淀库，延迟更慢，条目带热度 */
class AliasPoolSuggestionProvider implements SuggestionProvider {
  readonly id = 'alias-pool'
  readonly name = '教研组别名沉淀库'
  readonly blurb = '第二套慢回复建议：教研组积累的旧称和自造短名'
  readonly latency: [number, number] = [650, 1500]
  private failing = false

  setFailure(fail: boolean): void {
    this.failing = fail
  }
  isFailing(): boolean {
    return this.failing
  }

  async search(query: string): Promise<Suggestion[]> {
    await wait(pickLatency(this.latency))
    if (this.failing) {
      throw new Error(`「${this.name}」请求超时（已开启故障模拟），点重试或直接手动输入仍可添加标签`)
    }

    const q = query.trim()
    if (!q) {
      return [...ALIAS_POOL]
        .sort((a, b) => b.popularity - a.popularity)
        .slice(0, 8)
        .map((entry) => this.toSuggestion(entry.word, entry.canonicalId, entry.note ?? '教研组别名'))
    }

    const matched = ALIAS_POOL.filter((entry) => {
      return (
        rankScore(entry.word, q) <= 2 ||
        (entry.note ? normalizeKey(entry.note).includes(normalizeKey(q)) : false)
      )
    })

    return matched
      .map((entry) => this.toSuggestion(entry.word, entry.canonicalId, entry.note ?? '教研组别名'))
      .sort((a, b) => rankScore(a.label, q) - rankScore(b.label, q))
      .slice(0, 9)
  }

  private toSuggestion(word: string, canonicalId: string | undefined, note: string): Suggestion {
    const catalogItem = canonicalId
      ? CATALOG.find((item) => item.id === canonicalId)
      : undefined
    return {
      key: `${this.id}-${normalizeKey(word)}`,
      label: word,
      canonicalId: catalogItem?.id,
      canonicalName: catalogItem?.name,
      sourceId: this.id,
      sourceName: this.name,
      detail: catalogItem ? `${note} · 对应「${catalogItem.name}」` : note,
      matchKind: catalogItem ? 'pool' : 'custom',
    }
  }
}

/** 两个单例：演示页的故障开关直接操作它们，组件通过 props 注入 */
export const catalogProvider: SuggestionProvider = new CatalogSuggestionProvider()
export const poolProvider: SuggestionProvider = new AliasPoolSuggestionProvider()
