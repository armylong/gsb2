<script setup lang="ts">
// 两版参数叠看 + 任意外边/角接缝对读表
import { computed } from 'vue'
import { useEditor } from '../store'
import type { EdgeName } from '../geometry'

const ed = useEditor()

const ruleOptions = [
  { id: 'none', name: '正放' },
  { id: 'half', name: '错半格（隔行横移半格）' },
  { id: 'flipH', name: '水平翻面（隔行左右镜像）' },
  { id: 'flipV', name: '垂直翻面（隔行上下镜像）' },
] as const

const edgeNames: Record<EdgeName, string> = {
  left: '左边',
  right: '右边',
  top: '上边',
  bottom: '下边',
}

const rows = computed(() => {
  // 角点会在两条边上各出现一次，合并显示角接缝
  return ed.seamPairs.value
    .slice()
    .sort((a, b) => a.edge.localeCompare(b.edge) || a.at - b.at)
})

function pickSnapshot() {
  ed.refreshSnapshotB()
  ed.compareOn.value = true
}
function storeA() {
  ed.captureSnapshot('A')
  ed.refreshSnapshotB()
  ed.compareOn.value = true
}
function onRuleChange(e: Event) {
  // 切换翻面规则前，先把当前版收进 B；A 保持上次参数，各自保留规则
  ed.refreshSnapshotB()
  ed.repeat.rule = (e.target as HTMLSelectElement).value as typeof ed.repeat.rule
  ed.compareOn.value = !!ed.snapA.value
}
</script>

<template>
  <div class="compare">
    <h4>两版参数叠看</h4>
    <div class="snap-row">
      <button @click="storeA">把当前参数存为「上次 A」</button>
      <button @click="pickSnapshot" :disabled="!ed.snapA.value">刷新「本次 B」并叠看</button>
      <button @click="ed.clearSnapshots()" class="ghost">清空</button>
    </div>
    <div class="snap-labels">
      <div><i class="tag a">A 上次</i> {{ ed.snapA.value ? ed.snapA.value.label : '（未存）' }}</div>
      <div><i class="tag b">B 本次</i> {{ ed.snapB.value ? ed.snapB.value.label : '（跟随当前编辑）' }}</div>
    </div>
    <p class="note">
      切换翻面规则后 A、B 各自保留自己的规则与重复距；预览中 A 为红色叠影，B 正常上色。
    </p>

    <h4>排布规则</h4>
    <div class="rule-grid">
      <label v-for="r in ruleOptions" :key="r.id" :class="{ active: ed.repeat.rule === r.id }">
        <input type="radio" name="rule" :value="r.id" :checked="ed.repeat.rule === r.id" @change="onRuleChange" />
        {{ r.name }}
      </label>
    </div>
    <div class="pitch-row">
      <label>横向重复距 <input type="number" min="40" step="5" v-model.number="ed.repeat.pitchX" /></label>
      <label>纵向重复距 <input type="number" min="40" step="5" v-model.number="ed.repeat.pitchY" /></label>
    </div>

    <h4>外边 / 角接缝对读</h4>
    <p class="note">列出四条边上每个出边端点与对边同高度端点的配对；角点在相邻两边各计一次。点行可在编辑器与预览中定位。</p>
    <table class="seam-table">
      <thead>
        <tr>
          <th>边</th>
          <th>位置（沿边坐标）</th>
          <th>形状</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(r, i) in rows"
          :key="i"
          :class="{ bad: !r.matched, hi: ed.highlightedEdge.value?.edge === r.edge && Math.abs(ed.highlightedEdge.value.at - r.at) < 1 }"
          @click="ed.highlightedEdge.value = { edge: r.edge, at: r.at }"
        >
          <td>{{ edgeNames[r.edge] }}</td>
          <td>{{ r.flush ? `压边段起于 ${r.at.toFixed(1)}` : r.at.toFixed(1) }}</td>
          <td>{{ r.shapeId }}</td>
          <td>
            <span v-if="r.corner" class="pill corner">角落重复</span>
            <span v-else :class="['pill', r.matched ? 'ok' : 'no']">
              {{ r.matched ? (r.flush ? '跨边对上' : '对上') : '漏接' }}
            </span>
          </td>
        </tr>
        <tr v-if="rows.length === 0">
          <td colspan="4" class="empty">当前单元没有形状伸到边上，无缝可接（单张图案不会露缝）</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.compare {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}
h4 {
  margin: 10px 0 2px;
  font-size: 13px;
  color: #4a4234;
}
.snap-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
button {
  padding: 4px 10px;
  border-radius: 5px;
  border: 1px solid #b9b0a0;
  background: #fff;
  cursor: pointer;
}
button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
button.ghost {
  border-color: #d23f31;
  color: #d23f31;
}
.snap-labels {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12px;
  color: #5c564a;
}
.tag {
  font-style: normal;
  padding: 1px 6px;
  border-radius: 3px;
  color: #fff;
  margin-right: 4px;
}
.tag.a {
  background: #d23f31;
}
.tag.b {
  background: #2e6da4;
}
.note {
  margin: 2px 0;
  font-size: 12px;
  color: #7a7264;
  line-height: 1.5;
}
.rule-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
}
.rule-grid label {
  display: flex;
  gap: 4px;
  align-items: center;
  padding: 4px 6px;
  border: 1px solid #d8d2c4;
  border-radius: 5px;
  cursor: pointer;
}
.rule-grid label.active {
  border-color: #2e6da4;
  background: #eaf2fa;
}
.pitch-row {
  display: flex;
  gap: 10px;
  margin-top: 6px;
}
.pitch-row input {
  width: 72px;
  padding: 3px 5px;
}
.seam-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.seam-table th,
.seam-table td {
  border: 1px solid #ddd6c8;
  padding: 3px 6px;
  text-align: left;
}
.seam-table tbody tr {
  cursor: pointer;
}
.seam-table tr.hi {
  background: #fff3c4;
}
.seam-table tr.bad {
  color: #a33225;
}
.pill {
  padding: 1px 7px;
  border-radius: 9px;
  color: #fff;
  font-size: 11px;
}
.pill.ok {
  background: #2e8b57;
}
.pill.no {
  background: #d23f31;
}
.pill.corner {
  background: #c07e2a;
}
.empty {
  text-align: center;
  color: #9a9384;
}
</style>
