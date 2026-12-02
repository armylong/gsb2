<script setup lang="ts">
import { computed, ref } from 'vue'
import { useStore } from '../store/useStore'
import type { LookupResult } from '../domain/lookup'

const store = useStore()
const { state, lookup, runQuery, addMarker, removeMarker, selectSegment, boxById } = store

const fromInput = ref(state.lastQuery ? String(state.lastQuery.from) : '5.5')
const toInput = ref(state.lastQuery ? String(state.lastQuery.to) : '8.5')
const inputError = ref('')
const markerLabel = ref('')

const result = computed<LookupResult | null>(() =>
  state.lastQuery ? lookup(state.lastQuery) : null,
)

function execute() {
  inputError.value = ''
  const from = Number(fromInput.value)
  const to = Number(toInput.value)
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    inputError.value = '请输入数字深度'
    return
  }
  if (!(to > from)) {
    inputError.value = '深端必须大于浅端'
    return
  }
  runQuery({ from, to })
}

// 初始化时若持久化了上次查询，直接还原结果
if (state.lastQuery) {
  fromInput.value = String(state.lastQuery.from)
  toInput.value = String(state.lastQuery.to)
}

function saveSpanMarker() {
  if (!result.value) return
  addMarker('span', markerLabel.value, { ...result.value.query })
  markerLabel.value = ''
}

function saveLocatorAt(depth: number) {
  addMarker('locator', '', { from: depth, to: depth })
}

const kindLabel: Record<string, string> = {
  physical: '实物',
  'known-gap': '已知缺段',
  'unknown-loss': '缺失位置未知',
  'no-record': '无记录',
}
</script>

<template>
  <section class="panel">
    <h2>跨箱深度查找清单</h2>
    <div class="form-row">
      <div class="field">
        <label for="q-from">浅端 m</label>
        <input id="q-from" v-model="fromInput" inputmode="decimal" />
      </div>
      <div class="field">
        <label for="q-to">深端 m</label>
        <input id="q-to" v-model="toInput" inputmode="decimal" />
      </div>
      <button class="primary" @click="execute">查询</button>
    </div>
    <p v-if="inputError" class="error-text">{{ inputError }}</p>

    <div v-if="result" class="result">
      <div class="summary">
        <span class="tag" v-if="result.crossesBoxes">跨箱查询：涉及 {{ result.boxSummary.length }} 个箱</span>
        <span class="tag ok" v-else>单箱范围</span>
        <span class="tag">{{ result.missingRows.length }} 段找不到实物</span>
        <span class="tag" v-if="result.overlapRows.length">含重叠替代样本</span>
      </div>

      <h3>按箱汇总</h3>
      <ul class="box-summary">
        <li v-for="b in result.boxSummary" :key="b.boxId">
          <strong>{{ b.boxName }}</strong>：第 {{ b.cells.join('、') }} 格
        </li>
        <li v-if="result.boxSummary.length === 0" class="muted">该范围内没有任何实物箱格</li>
      </ul>

      <h3>按深度排列的明细</h3>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>深度区间 (m)</th>
              <th>类型</th>
              <th>箱格 / 说明</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in result.rows" :key="i" :class="row.kind">
              <td class="num">{{ row.from.toFixed(2) }} – {{ row.to.toFixed(2) }}</td>
              <td>
                <span class="tag" :class="row.kind === 'physical' ? 'ok' : row.kind === 'known-gap' ? '' : 'invalid'">
                  {{ kindLabel[row.kind] }}
                </span>
              </td>
              <td>
                <template v-if="row.kind === 'physical'">
                  <div v-for="s in row.segments" :key="s.id" class="seg-line">
                    <button class="link-btn" @click="selectSegment(s.id)">
                      {{ s.id }}{{ s.isReplacement ? '（补取芯）' : '' }}
                      → {{ boxById(s.boxId)?.name }} 第 {{ s.cellIndex }} 格
                    </button>
                    <span v-if="row.alternatives.some(a => a.id === s.id)" class="tag" style="margin-left: 6px">重叠替代样本</span>
                  </div>
                </template>
                <template v-else>
                  <span>{{ row.gapNote ?? row.reason }}</span>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="form-row marker-save">
        <div class="field grow">
          <label for="m-label">把本次区间存为跨箱标记（可选命名）</label>
          <input id="m-label" v-model="markerLabel" placeholder="如：断层影响带复核" />
        </div>
        <button @click="saveSpanMarker">存标记</button>
      </div>
    </div>

    <div v-if="state.markers.length" class="markers">
      <h3>已保存标记（更正后自动重算；失效/不确定的保留并注明原因）</h3>
      <ul>
        <li v-for="m in state.markers" :key="m.id">
          <span class="tag" :class="m.status">
            {{ m.status === 'ok' ? '有效' : m.status === 'uncertain' ? '不确定' : '失效' }}
          </span>
          <strong>{{ m.label }}</strong>
          <span class="muted num">
            {{ m.kind === 'locator' ? `${m.from.toFixed(2)} m` : `${m.from.toFixed(2)}–${m.to.toFixed(2)} m` }}
          </span>
          <span v-if="m.boxSnapshot.length" class="muted">箱：{{ m.boxSnapshot.map(id => boxById(id)?.name ?? id).join('、') }}</span>
          <span v-if="m.reason" class="reason">{{ m.reason }}</span>
          <span class="marker-actions">
            <button v-if="m.kind === 'locator'" class="mini" @click="saveLocatorAt(m.from)">重定位</button>
            <button class="mini danger" @click="removeMarker(m.id)">删除</button>
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.result {
  margin-top: 12px;
}
.summary {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
h3 {
  font-size: 13px;
  margin: 14px 0 6px;
  color: var(--text-secondary);
}
.box-summary {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
}
.num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
tr.known-gap td,
tr.unknown-loss td,
tr.no-record td {
  color: var(--text-secondary);
}
.seg-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px 0;
}
.link-btn {
  border: none;
  background: none;
  padding: 0;
  color: var(--series-1);
  text-align: left;
}
.link-btn:hover {
  text-decoration: underline;
  background: none;
}
.marker-save {
  margin-top: 12px;
}
.grow {
  flex: 1 1 180px;
}
.markers ul {
  margin: 0;
  padding-left: 0;
  list-style: none;
  display: grid;
  gap: 8px;
}
.markers li {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 13px;
}
.reason {
  flex-basis: 100%;
  font-size: 12px;
  color: var(--serious);
  padding-left: 4px;
}
.marker-actions {
  margin-left: auto;
  display: flex;
  gap: 6px;
}
.mini {
  padding: 2px 8px;
  font-size: 12px;
}
.mini.danger {
  color: var(--critical);
}
</style>
