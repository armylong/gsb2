<script setup lang="ts">
import { ref, watch } from 'vue'
import type { TallyResult } from '../chem/types'
import { useStore } from '../store/useStore'

const props = defineProps<{
  tally: TallyResult
}>()

const store = useStore()
const flashing = ref<Set<string>>(new Set())
const prevTotals = ref<Record<string, { l: number | null; r: number | null }>>({})

// 任一数字变化时给对应元素行加一次闪烁，呼应“每次只动一个数”
watch(
  () => props.tally,
  (next) => {
    const changed = new Set<string>()
    for (const el of next.elements) {
      const row = next.rows[el]
      const prev = prevTotals.value[el]
      if (!prev || prev.l !== row.leftTotal || prev.r !== row.rightTotal) {
        changed.add(el)
      }
      prevTotals.value[el] = { l: row.leftTotal, r: row.rightTotal }
    }
    if (changed.size > 0) {
      flashing.value = changed
      window.setTimeout(() => {
        flashing.value = new Set()
      }, 900)
    }
  },
  { deep: true },
)

function pickElement(element: string) {
  if (store.state.selectedElement === element) {
    store.selectElement(null)
    store.setHighlightedTerms([])
    return
  }
  store.selectElement(element)
  const row = props.tally.rows[element]
  const ids = [...row.leftContribs, ...row.rightContribs].map((c) => c.termId)
  store.setHighlightedTerms(ids)
}
</script>

<template>
  <div class="panel tally-panel">
    <h2>元素计数（点一行可追溯参与项）</h2>
    <div v-if="tally.elements.length === 0" class="muted">
      先在左边写出分子式，这里会按元素列出左右两边的原子总数。
    </div>
    <table v-else class="tally-table">
      <thead>
        <tr>
          <th>元素</th>
          <th>左边总数</th>
          <th>右边总数</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="el in tally.elements"
          :key="el"
          class="tally-row"
          :class="{
            selected: store.state.selectedElement === el,
            flash: flashing.has(el),
          }"
          @click="pickElement(el)"
        >
          <td class="el-symbol">{{ el }}</td>
          <td class="count">
            <span v-if="tally.rows[el].leftTotal === null" class="missing">?</span>
            <span v-else>{{ tally.rows[el].leftTotal }}</span>
          </td>
          <td class="count">
            <span v-if="tally.rows[el].rightTotal === null" class="missing">?</span>
            <span v-else>{{ tally.rows[el].rightTotal }}</span>
          </td>
          <td>
            <span v-if="tally.rows[el].balanced" class="tag tag-ok">相等</span>
            <span v-else class="tag tag-warn">不等</span>
          </td>
        </tr>
      </tbody>
    </table>

    <div v-if="store.state.selectedElement" class="contrib-detail">
      <h3>
        {{ store.state.selectedElement }} 的参与项
        <button class="ghost close" @click="pickElement(store.state.selectedElement!)">
          收起
        </button>
      </h3>
      <template
        v-for="side in ['left', 'right'] as const"
        :key="side"
      >
        <div class="contrib-side">{{ side === 'left' ? '反应物一侧' : '生成物一侧' }}</div>
        <div
          v-for="c in tally.rows[store.state.selectedElement!][
            side === 'left' ? 'leftContribs' : 'rightContribs'
          ]"
          :key="c.termId"
          class="contrib-row"
        >
          <span class="formula-name">{{ c.formula }}</span>
          <span class="muted">
            分子内 {{ c.perMolecule }} 个 × 系数
            <strong>{{ c.coefficient ?? '？' }}</strong> =
            <strong>{{ c.total ?? '？' }}</strong>
          </span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.tally-table {
  width: 100%;
  border-collapse: collapse;
}

.tally-table th,
.tally-table td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
}

.tally-table th {
  font-size: 13px;
  color: var(--ink-soft);
  font-weight: 600;
}

.tally-row {
  cursor: pointer;
}

.tally-row:hover {
  background: var(--bg);
}

.tally-row.selected {
  background: var(--primary-soft);
}

.el-symbol {
  font-family: 'STIX Two Text', 'Times New Roman', serif;
  font-weight: 700;
  font-size: 17px;
}

.count {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.missing {
  color: var(--warn);
}

.contrib-detail {
  margin-top: 14px;
  border-top: 1px dashed var(--line);
  padding-top: 10px;
}

.contrib-detail h3 {
  margin: 0 0 8px;
  font-size: 14px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.contrib-side {
  font-size: 12.5px;
  color: var(--ink-soft);
  margin-top: 6px;
}

.contrib-row {
  display: flex;
  gap: 10px;
  align-items: baseline;
  padding: 3px 0 3px 8px;
}

.formula-name {
  font-family: 'STIX Two Text', 'Times New Roman', serif;
  font-weight: 600;
  min-width: 92px;
}

.close {
  font-size: 12px;
}
</style>
