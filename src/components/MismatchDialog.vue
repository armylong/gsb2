<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BoardState, DivisionMismatch, MismatchEdge, setDivisionKeep, snapEdge } from '../lib/board'
import { Frac, eq, sub, fmt, fmtEq } from '../lib/frac'
import FracText from './FracText.vue'

const props = defineProps<{
  state: BoardState
  mismatch: DivisionMismatch
  newCount: number
}>()
const emit = defineEmits<{
  confirm: [next: BoardState]
  cancel: []
}>()

type Choice = 'keep' | 'lo' | 'hi'
const choices = ref<Record<string, Choice>>({})

watch(() => props.mismatch, (mm) => {
  const init: Record<string, Choice> = {}
  for (const e of mm.edges) init[edgeKey(e)] = 'keep'
  choices.value = init
}, { immediate: true })

function edgeKey(e: MismatchEdge): string {
  return `${fmt(e.boundary)}@${fmt(e.lo)}`
}

const countLabel = computed(() => props.mismatch.axis === 'x' ? '竖向（列）' : '横向（行）')

function previewState(): BoardState {
  let s = setDivisionKeep(props.state, props.mismatch.axis, props.newCount)
  for (const e of props.mismatch.edges) {
    const c = choices.value[edgeKey(e)]
    if (c === 'lo' && !eq(e.lo, e.boundary)) s = snapEdge(s, props.mismatch.axis, e.boundary, e.lo)
    if (c === 'hi' && !eq(e.hi, e.boundary)) s = snapEdge(s, props.mismatch.axis, e.boundary, e.hi)
  }
  return s
}

function doConfirm() {
  emit('confirm', previewState())
}
</script>

<template>
  <div class="modal-mask" @pointerdown.self="emit('cancel')">
    <div class="modal">
      <h3>旧边界与新格线对不上</h3>
      <p class="modal__sub">
        把{{ countLabel }}改成 <b>{{ newCount }}</b> 等分后，下面的旧选区边界落不到新格线上
        （红虚线已在图上标出）。每条边可以独立选择：
      </p>

      <table class="edge-table">
        <thead>
          <tr>
            <th>旧边界（实际位置）</th>
            <th>左侧新格线</th>
            <th>精确相差</th>
            <th>右侧新格线</th>
            <th>精确相差</th>
            <th>处理</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in mismatch.edges" :key="edgeKey(e)">
            <td><b class="bad"><FracText :value="e.boundary" /></b></td>
            <td><FracText :value="e.lo" /></td>
            <td class="diff">{{ fmtEq(sub(e.boundary, e.lo)) }}</td>
            <td><FracText :value="e.hi" /></td>
            <td class="diff">{{ fmtEq(sub(e.hi, e.boundary)) }}</td>
            <td>
              <label><input type="radio" :name="edgeKey(e)" value="keep"
                            v-model="choices[edgeKey(e)]" /> 保留实际边界</label>
              <label><input type="radio" :name="edgeKey(e)" value="lo"
                            v-model="choices[edgeKey(e)]"
                            :disabled="eq(e.lo, e.boundary)" /> 吸到左格线</label>
              <label><input type="radio" :name="edgeKey(e)" value="hi"
                            v-model="choices[edgeKey(e)]"
                            :disabled="eq(e.hi, e.boundary)" /> 吸到右格线</label>
            </td>
          </tr>
        </tbody>
      </table>

      <p class="modal__note">
        「保留实际边界」染色面积不变，只是选区不再贴整格；「吸到格线」选区变成整格，
        面积会按吸附后的边界改变。所有差值都是精确分数，不做小数近似。
      </p>

      <div class="modal__btns">
        <button class="btn" @click="emit('cancel')">取消</button>
        <button class="btn btn--primary" @click="doConfirm">确定</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed; inset: 0;
  background: rgba(33, 37, 41, 0.45);
  display: flex; align-items: center; justify-content: center;
  z-index: 50; padding: 24px;
}
.modal {
  background: #fff; border-radius: 12px; padding: 22px 24px;
  max-width: 860px; width: 100%; max-height: 86vh; overflow: auto;
  box-shadow: 0 12px 40px rgba(0,0,0,.25);
}
h3 { margin: 0 0 10px; color: #212529; }
.modal__sub { color: #495057; margin: 0 0 14px; }
.edge-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.edge-table th, .edge-table td {
  border: 1px solid #dee2e6; padding: 8px 10px; text-align: center;
}
.edge-table th { background: #f1f3f5; }
.edge-table label { display: block; margin: 3px 0; white-space: nowrap; }
.bad { color: #e03131; }
.diff { color: #7048e8; font-family: ui-serif, 'Songti SC', serif; }
.modal__note {
  font-size: 13px; color: #868e96; background: #f8f9fa;
  padding: 10px 12px; border-radius: 8px; margin: 14px 0;
}
.modal__btns { display: flex; justify-content: flex-end; gap: 10px; }
</style>
