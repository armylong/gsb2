import { computed, reactive, ref, watch } from 'vue'
import { sortItems, explainDiff } from '../domain/sort'
import { checkRelations } from '../domain/relations'
import { pinVersion, viewPinned, uid } from '../domain/versions'
import { buildMarkdown } from '../domain/export'
import { SEED_ITEMS, SEED_RULES, SEED_RELATIONS } from '../domain/seed'
import type {
  CompareMode,
  DiffExplanation,
  Item,
  PinnedVersion,
  PriorityRule,
  Relation,
  SortConfig,
  TiePolicy
} from '../domain/types'

const STORAGE_KEY = 'code-order-check-state-v1'

interface PersistShape {
  items: Item[]
  config: SortConfig
  relations: Relation[]
  pinned: PinnedVersion[]
}

function loadInitial(): PersistShape {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as PersistShape
      if (Array.isArray(parsed.items) && parsed.config) return parsed
    }
  } catch {
    // 损坏的本地缓存直接回落到种子数据
  }
  return {
    items: structuredClone(SEED_ITEMS),
    config: {
      left: 'literal',
      right: 'numeric',
      rules: structuredClone(SEED_RULES),
      tiePolicy: 'continue'
    },
    relations: structuredClone(SEED_RELATIONS),
    pinned: []
  }
}

const initial = loadInitial()

const items = ref<Item[]>(initial.items)
const config = reactive<SortConfig>(initial.config)
const relations = ref<Relation[]>(initial.relations)
const pinned = ref<PinnedVersion[]>(initial.pinned)

/** 当前选中待比较的两个条目 id */
const selectedIds = ref<string[]>([])
/** 解释面板使用的比较模式, 默认跟随右列 */
const diffMode = ref<CompareMode>('numeric')

watch(
  [items, config, relations, pinned],
  () => {
    const payload: PersistShape = {
      items: items.value,
      config: { ...config, rules: config.rules },
      relations: relations.value,
      pinned: pinned.value
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  },
  { deep: true }
)

export function useStore() {
  const leftSort = computed(() => sortItems(items.value, config.left, config.rules, config.tiePolicy))
  const rightSort = computed(() =>
    sortItems(items.value, config.right, config.rules, config.tiePolicy)
  )

  /** 关系检查以右列次序为基准, 无关节点保持该排序 */
  const relationCheck = computed(() =>
    checkRelations(relations.value, items.value, rightSort.value.ranked.map((r) => r.id))
  )

  const selectedItems = computed<Item[]>(() =>
    selectedIds.value
      .map((id) => items.value.find((it) => it.id === id))
      .filter((it): it is Item => Boolean(it))
  )

  const diff = computed<DiffExplanation | null>(() => {
    const pair = selectedItems.value
    if (pair.length !== 2) return null
    return explainDiff(pair[0], pair[1], diffMode.value, config.rules, config.tiePolicy)
  })

  const pinnedViews = computed(() => pinned.value.map((v) => viewPinned(v, items.value)))

  function toggleSelect(id: string) {
    const idx = selectedIds.value.indexOf(id)
    if (idx >= 0) {
      selectedIds.value.splice(idx, 1)
      return
    }
    if (selectedIds.value.length >= 2) selectedIds.value.shift()
    selectedIds.value.push(id)
  }

  function addItem(code: string, label: string) {
    const entryIndex = items.value.reduce((max, it) => Math.max(max, it.entryIndex), -1) + 1
    items.value.push({ id: uid('item'), code, label, entryIndex })
  }

  function updateItem(id: string, patch: Partial<Pick<Item, 'code' | 'label'>>) {
    const target = items.value.find((it) => it.id === id)
    if (target) Object.assign(target, patch)
  }

  function removeItem(id: string) {
    items.value = items.value.filter((it) => it.id !== id)
    selectedIds.value = selectedIds.value.filter((x) => x !== id)
  }

  function addRule(kind: PriorityRule['kind']) {
    config.rules.push({ id: uid('rule'), kind, pattern: '', rank: nextRank() })
  }

  function removeRule(id: string) {
    config.rules = config.rules.filter((r) => r.id !== id)
  }

  function setTiePolicy(policy: TiePolicy) {
    config.tiePolicy = policy
  }

  function addRelation(beforeCode: string, afterCode: string) {
    relations.value.push({ id: uid('rel'), beforeCode, afterCode })
  }

  function removeRelation(id: string) {
    relations.value = relations.value.filter((r) => r.id !== id)
  }

  function pinCurrent(name: string, note: string) {
    pinned.value.unshift(
      pinVersion({
        name,
        mode: config.right,
        tiePolicy: config.tiePolicy,
        rules: config.rules,
        relations: relations.value,
        order: rightSort.value.ranked.map((r) => r.id),
        items: items.value,
        note
      })
    )
  }

  function removePinned(id: string) {
    pinned.value = pinned.value.filter((v) => v.id !== id)
  }

  function exportMarkdown(versionId: string | null) {
    const version =
      pinned.value.find((v) => v.id === versionId) ??
      pinVersion({
        name: `试算导出-${new Date().toLocaleString('zh-CN', { hour12: false })}`,
        mode: config.right,
        tiePolicy: config.tiePolicy,
        rules: config.rules,
        relations: relations.value,
        order: rightSort.value.ranked.map((r) => r.id),
        items: items.value,
        note: '导出时即时固定, 未存入版本列表'
      })
    const md = buildMarkdown({
      version,
      currentItems: items.value,
      rules: config.rules,
      tiePolicy: config.tiePolicy,
      relations: relations.value
    })
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${version.name.replace(/[\\/:*?"<>|\s]+/g, '_')}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  function resetAll() {
    items.value = structuredClone(SEED_ITEMS)
    config.left = 'literal'
    config.right = 'numeric'
    config.rules = structuredClone(SEED_RULES)
    config.tiePolicy = 'continue'
    relations.value = structuredClone(SEED_RELATIONS)
    pinned.value = []
    selectedIds.value = []
  }

  return {
    items,
    config,
    relations,
    pinned,
    selectedIds,
    diffMode,
    leftSort,
    rightSort,
    relationCheck,
    selectedItems,
    diff,
    pinnedViews,
    toggleSelect,
    addItem,
    updateItem,
    removeItem,
    addRule,
    removeRule,
    setTiePolicy,
    addRelation,
    removeRelation,
    pinCurrent,
    removePinned,
    exportMarkdown,
    resetAll
  }
}

function nextRank(): number {
  const max = config.rules.reduce((m, r) => Math.max(m, r.rank), 0)
  return Math.min(max + 10, 990)
}
