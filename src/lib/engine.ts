// 核心推导：阅读顺序、问题检测、基线比对
import type {
  Baseline,
  CourseCard,
  DiffEntry,
  DiffSummary,
  ImageAsset,
  Issue,
  SpeechSource,
  TranscriptEntry,
} from '../types.ts'

interface ResolvedName {
  text: string
  source: SpeechSource
}

/** 取图片本身的有效说明：卡片单独说明优先，否则回落到素材共用说明 */
export function resolveImageName(card: CourseCard, asset: ImageAsset | undefined): ResolvedName {
  if (card.localAlt.trim() !== '') return { text: card.localAlt.trim(), source: 'alt' }
  if (asset && asset.sharedAlt.trim() !== '') return { text: asset.sharedAlt.trim(), source: 'sharedAlt' }
  return { text: '', source: 'empty' }
}

/** 模拟加载失败时浏览器给出的文件名 */
export function fallbackFileName(src: string | undefined): string {
  if (!src) return '（图片缺失，没有地址）'
  if (src.startsWith('data:')) return '（内联图片，无文件名）'
  try {
    const u = new URL(src, 'http://local.invalid')
    const seg = u.pathname.split('/').filter(Boolean).pop()
    return seg ? decodeURIComponent(seg) : src
  } catch {
    return src
  }
}

/** 悬空引用（素材不存在）时给出的占位文件名 */
export function danglingName(assetId: string): string {
  return `（缺失素材：${assetId}）`
}

/** 按 DOM 阅读顺序推导“不看图时听到的文字” */
export function buildTranscript(cards: CourseCard[], assets: ImageAsset[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []

  cards.forEach((card) => {
    const exists = assets.some((a) => a.id === card.assetId)
    // 悬空引用一律按“图加载失败”处理，且悬空素材不再提供共用说明
    const asset = exists ? assets.find((a) => a.id === card.assetId) : undefined
    const broken = !exists || asset!.forceBroken
    const failName = (): string => (exists ? fallbackFileName(asset!.src) : danglingName(card.assetId))
    let ordinal = 0
    const push = (e: Omit<TranscriptEntry, 'key' | 'cardId' | 'ordinal' | 'brokenImage' | 'skipped'> &
      Partial<Pick<TranscriptEntry, 'skipped'>>) => {
      entries.push({
        key: `${card.id}:${ordinal}`,
        cardId: card.id,
        ordinal,
        brokenImage: broken,
        skipped: false,
        ...e,
      })
      ordinal += 1
    }

    switch (card.purpose) {
      case 'decorative': {
        push({ spoken: '', source: 'none', role: '装饰图', skipped: true })
        break
      }

      case 'informative': {
        const name = resolveImageName(card, asset)
        if (name.text === '' && broken) {
          push({ spoken: failName(), source: 'empty', role: '图（加载失败）' })
        } else {
          push({ spoken: name.text, source: name.source, role: '图' })
        }
        break
      }

      case 'captioned': {
        const captionOn = card.captionVisible && card.caption.trim() !== ''
        if (captionOn) {
          // 规范做法：图注承担信息，图本身置装饰（alt 为空）；
          // 但若卡片单独写了 alt，图就会先被读一遍 —— 可能与图注撞句
          if (card.localAlt.trim() !== '') {
            push({ spoken: card.localAlt.trim(), source: 'alt', role: '图' })
          }
          push({ spoken: card.caption.trim(), source: 'caption', role: '图注' })
        } else {
          // 图注不可见（只在别处）或为空：信息只能靠图自己的说明
          const name = resolveImageName(card, asset)
          if (name.text === '' && broken) {
            push({ spoken: failName(), source: 'empty', role: '图（加载失败）' })
          } else {
            push({ spoken: name.text, source: name.source, role: '图' })
          }
        }
        break
      }

      case 'linked': {
        const role = card.asButton ? '按钮' : '链接'
        if (card.linkText.trim() !== '') {
          push({ spoken: card.linkText.trim(), source: 'linkName', role })
        } else {
          const name = resolveImageName(card, asset)
          if (name.text === '' && broken) {
            push({ spoken: failName(), source: 'empty', role: `${role}（图加载失败）` })
          } else {
            push({ spoken: name.text, source: name.source, role })
          }
        }
        break
      }
    }
  })

  return entries
}

/** 检测：空名称、说明重复、引用不存在、同一句听两遍 */
export function detectIssues(
  cards: CourseCard[],
  assets: ImageAsset[],
  entries: TranscriptEntry[],
): Issue[] {
  const issues: Issue[] = []
  const titleOf = (id: string) => cards.find((c) => c.id === id)?.title ?? id

  // 空名称：没有任何有效名称（浏览器对坏图兜底读出的文件名/占位名不算有效名称）
  for (const e of entries) {
    if (!e.skipped && e.source === 'empty') {
      issues.push({
        id: `empty:${e.key}`,
        kind: 'emptyName',
        message: `《${titleOf(e.cardId)}》里的${e.role}没有任何可朗读名称`,
        cardIds: [e.cardId],
      })
    }
  }

  // 同一句听两遍（同一卡片内出现相同的非空朗读文本）
  for (const card of cards) {
    const own = entries.filter((e) => e.cardId === card.id && !e.skipped && e.spoken.trim() !== '')
    const seen = new Map<string, number>()
    for (const e of own) seen.set(e.spoken, (seen.get(e.spoken) ?? 0) + 1)
    for (const [text, count] of seen) {
      if (count > 1) {
        issues.push({
          id: `double:${card.id}:${text.slice(0, 8)}`,
          kind: 'doubleRead',
          message: `《${card.title}》中“${text}”被朗读了 ${count} 遍`,
          cardIds: [card.id],
          text,
        })
      }
    }
  }

  // 说明重复（跨卡片相同的非空名称/说明；空名称与装饰图不参与）
  const textToCards = new Map<string, Set<string>>()
  for (const e of entries) {
    if (e.skipped || e.source === 'empty' || e.source === 'caption' || e.spoken.trim() === '') continue
    if (!textToCards.has(e.spoken)) textToCards.set(e.spoken, new Set())
    textToCards.get(e.spoken)!.add(e.cardId)
  }
  for (const [text, ids] of textToCards) {
    if (ids.size > 1) {
      const cardIds = [...ids]
      issues.push({
        id: `dup:${text.slice(0, 8)}`,
        kind: 'duplicate',
        message: `同一句说明出现在 ${cardIds.length} 张卡片：${cardIds.map(titleOf).map((t) => `《${t}》`).join('、')}`,
        cardIds,
        text,
      })
    }
  }

  // 引用不存在
  for (const card of cards) {
    if (!assets.some((a) => a.id === card.assetId)) {
      issues.push({
        id: `dangling:${card.id}`,
        kind: 'dangling',
        message: `《${card.title}》引用的素材已不存在`,
        cardIds: [card.id],
      })
    }
  }

  const order: Record<string, number> = { emptyName: 0, doubleRead: 1, dangling: 2, duplicate: 3 }
  return issues.sort((a, b) => order[a.kind] - order[b.kind])
}

/** 改共用说明前的影响面：哪些卡片正在随这张素材的共用说明变化 */
export function affectedCards(assetId: string, cards: CourseCard[]): CourseCard[] {
  return cards.filter((c) => c.assetId === assetId && c.localAlt.trim() === '' && c.purpose !== 'decorative')
}

/** 与保存的参照比对：新增 / 消失 / 挪位 */
export function diffBaseline(baseline: Baseline, current: TranscriptEntry[]): DiffEntry[] {
  const baseIndex = new Map(baseline.entries.map((e, i) => [e.key, i]))
  const currentKeys = new Set(current.map((e) => e.key))

  const result: DiffEntry[] = current.map((e, i) => {
    const bi = baseIndex.get(e.key)
    const status = bi === undefined ? 'new' : bi !== i ? 'moved' : 'unchanged'
    return { ...e, status }
  })

  for (const b of baseline.entries) {
    if (!currentKeys.has(b.key)) {
      result.push({
        key: b.key,
        cardId: b.cardId,
        ordinal: -1,
        spoken: b.spoken,
        source: b.source,
        role: b.role,
        brokenImage: false,
        skipped: false,
        status: 'removed',
      })
    }
  }
  return result
}

export function summarizeDiff(diff: DiffEntry[]): DiffSummary {
  return {
    added: diff.filter((d) => d.status === 'new').length,
    removed: diff.filter((d) => d.status === 'removed').length,
    moved: diff.filter((d) => d.status === 'moved').length,
    unchanged: diff.filter((d) => d.status === 'unchanged').length,
  }
}
