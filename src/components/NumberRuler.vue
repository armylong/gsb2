<script setup lang="ts">
import { computed } from 'vue'
import type { FixtureSpec, LightGroup, PlacementReport, Zone } from '../types'
import { buildOccupancy, rangeText, specWidth, zoneCellKey } from '../domain/placement'
import { groupColor, readableText, withAlpha } from '../domain/colors'
import type { SeedHighlight } from '../data/seed'

const props = withDefaults(
  defineProps<{
    zone: Zone
    groups: readonly LightGroup[]
    specs: readonly FixtureSpec[]
    /** 当前单灯草稿试算报告（仅当 zone 匹配时渲染投影条） */
    draft?: PlacementReport | null
    highlights?: SeedHighlight[]
    /** 外部联动高亮的灯组 id（对照视图/选中联动） */
    linkedGroupId?: string | null
    /** 分区定位闪烁的号码集合 */
    flashNumbers?: number[]
    interactive?: boolean
  }>(),
  { draft: null, highlights: () => [], linkedGroupId: null, flashNumbers: () => [], interactive: true },
)

const emit = defineEmits<{
  (e: 'cell-click', zoneId: string, number: number): void
}>()

const occupancy = computed(() => buildOccupancy(props.groups, props.specs))

interface CellView {
  n: number
  occupant?: LightGroup
  color?: string
  textColor?: string
  draftState?: 'ok' | 'range' | 'collision'
  title: string
  flash: boolean
  linked: boolean
}

const cells = computed<CellView[]>(() => {
  const list: CellView[] = []
  const draft = props.draft && props.draft.zoneId === props.zone.id ? props.draft : null
  const collisionNums = new Set(draft?.collisions.map((c) => c.number) ?? [])
  const rangeNums = new Set<number>()
  for (const v of draft?.rangeViolations ?? []) for (const n of v.numbers) rangeNums.add(n)

  for (let n = props.zone.min; n <= props.zone.max; n++) {
    const occ = occupancy.value.get(zoneCellKey(props.zone.id, n))
    let draftState: CellView['draftState'] | undefined
    if (draft && draft.cells.includes(n)) {
      if (rangeNums.has(n)) draftState = 'range'
      else if (collisionNums.has(n)) draftState = 'collision'
      else draftState = 'ok'
    }
    const w = occ ? specWidth(props.specs, occ.specId) : 1
    list.push({
      n,
      occupant: occ,
      color: occ ? groupColor(occ.id) : undefined,
      textColor: occ ? readableText(groupColor(occ.id)) : undefined,
      draftState,
      title: occ
        ? `${props.zone.name} · ${n} 号 → ${occ.name}（占用 ${rangeText(occ.start, w)}）${occ.locked ? ' · 已锁定' : ''}`
        : `${props.zone.name} · ${n} 号 · 空号（点击可反查）`,
      flash: props.flashNumbers.includes(n),
      linked: !!occ && occ.id === props.linkedGroupId,
    })
  }
  return list
})

const brackets = computed(() =>
  (props.highlights ?? [])
    .filter((h) => h.zoneId === props.zone.id)
    .map((h) => {
      const len = h.to - h.from + 1
      return {
        ...h,
        label: h.label ?? h.title,
        level: h.level ?? 0,
        style: {
          left: `calc(${(h.from - props.zone.min) * (30 + 4)}px)`,
          width: `calc(${len} * 30px + ${len - 1} * 4px)`,
        } as Record<string, string>,
      }
    }),
)

const showDraftTrack = computed(() => !!props.draft && props.draft.zoneId === props.zone.id)

function cellStyle(c: CellView): Record<string, string> {
  // 主号码带始终渲染已提交占用；试算状态只出现在下方投影条，保证原表不被试算改写
  if (c.occupant && c.color) {
    return {
      background: `linear-gradient(180deg, ${withAlpha(c.color, 0.92)}, ${withAlpha(c.color, 0.78)})`,
      color: c.textColor ?? '#14181f',
      borderColor: withAlpha(c.color, 0.9),
    }
  }
  return {}
}

function onClick(c: CellView): void {
  if (!props.interactive) return
  emit('cell-click', props.zone.id, c.n)
}
</script>

<template>
  <div class="ruler-wrap">
    <!-- 教学高亮括号 -->
    <div
      v-for="b in brackets"
      :key="b.title"
      class="seg-bracket"
      :class="[`kind-${b.kind}`, `level-${b.level}`]"
      :style="b.style"
      :title="`${b.title}：${b.desc}`"
    >
      <span class="seg-label">{{ b.label }}</span>
    </div>

    <div class="ruler" role="grid" :aria-label="`${zone.name}号码带`">
      <component
        :is="interactive ? 'button' : 'div'"
        v-for="c in cells"
        :key="c.n"
        type="button"
        class="num-cell"
        :class="{
          'is-occupied': !!c.occupant,
          'is-linked': c.linked,
          'is-flash': c.flash,
        }"
        :style="cellStyle(c)"
        :title="c.title"
        :aria-label="c.title"
        @click="onClick(c)"
      >
        {{ c.n }}
      </component>
    </div>

    <!-- 单灯试算投影条（与正式号码带严格分开，不改原表） -->
    <div v-if="showDraftTrack" class="draft-track">
      <span class="draft-track-tag">试算投影</span>
      <div class="ruler">
        <span
          v-for="c in cells"
          :key="`d-${c.n}`"
          class="num-cell"
          :class="{
            'is-draft-ok': c.draftState === 'ok',
            'is-range-out': c.draftState === 'range',
            'is-collision': c.draftState === 'collision',
          }"
          :title="c.draftState ? `试算占用 ${c.n}：${c.draftState === 'ok' ? '无冲突' : c.draftState === 'range' ? '超出分区范围' : '与其他灯组撞号'}` : `${c.n} 号不在试算范围内`"
        >
          {{ c.n }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ruler-wrap {
  overflow-x: auto;
  padding-bottom: 6px;
}
</style>
