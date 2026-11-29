<script setup lang="ts">
/**
 * 选中部件的详情：状态、各方向路线、条件组（必须先拆 AND / 二选一 OR）、
 * 卡点提示、动作按钮（试试看只给反馈，真正执行才动柜子）。
 */
import { computed } from 'vue'
import { evaluate, ACTION_LABEL, STATE_LABEL } from '../engine/engine'
import type {
  ActionKind,
  CabinetDef,
  ConditionResult,
  PartState,
  PracticeMode,
  RouteResult,
} from '../engine/types'

const props = defineProps<{
  cabinet: CabinetDef
  partId: string
  states: Record<string, PartState>
  mode: PracticeMode
  selectedRouteId: string | null
}>()

const emit = defineEmits<{
  (e: 'select-route', routeId: string): void
  (e: 'try', kind: ActionKind): void
  (e: 'execute', kind: ActionKind, routeId?: string): void
  (e: 'enqueue', kind: ActionKind, routeId?: string): void
}>()

const part = computed(() => props.cabinet.parts.find((p) => p.id === props.partId)!)
const state = computed<PartState>(() => props.states[props.partId] ?? 'installed')

const mainKind = computed<ActionKind>(() => (props.mode === 'disassemble' ? 'remove' : 'install'))

const evaluation = computed(() =>
  evaluate(
    props.cabinet,
    mainKind.value,
    props.partId,
    props.states,
    props.selectedRouteId ?? undefined,
  ),
)

const routes = computed<RouteResult[]>(() => evaluation.value.routes ?? [])

const chosenRoute = computed(
  () =>
    routes.value.find((r) => r.routeId === props.selectedRouteId) ??
    routes.value.find((r) => r.feasible) ??
    routes.value[0] ??
    null,
)

function groupState(g: ConditionResult[]): { met: boolean; text: string } {
  const met = g.some((c) => c.satisfied)
  const text = g.map((c) => c.label).join(' 或 ')
  return { met, text }
}
</script>

<template>
  <div class="panel">
    <h2>
      {{ part.name }}
      <span class="badge" :class="state">{{ STATE_LABEL[state] }}</span>
      <span class="muted" style="margin-left: 6px">{{ part.kind }}</span>
    </h2>

    <p v-if="part.openable" class="muted">
      活动盖：打开即可让出通道，也可以整件取走——下面条件里「打开或取走」就是二选一。
    </p>

    <!-- 活动盖的开/合，两种模式下都允许 -->
    <div v-if="part.openable" class="part-actions">
      <button v-if="state === 'installed'" @click="emit('execute', 'open')">
        打开（实际）
      </button>
      <button v-if="state === 'installed'" @click="emit('try', 'open')">试试看打开</button>
      <button v-if="state === 'open'" @click="emit('execute', 'close')">合上（实际）</button>
      <button v-if="state === 'open'" @click="emit('try', 'close')">试试看合上</button>
    </div>

    <h3>{{ mode === 'disassemble' ? '取出路线' : '装回路线' }}（点击选择，视图同步标卡点）</h3>

    <div
      v-for="r in routes"
      :key="r.routeId"
      class="route-card"
      :class="[
        r.feasible ? 'feasible' : 'blocked',
        chosenRoute?.routeId === r.routeId ? 'selected' : '',
      ]"
      @click="emit('select-route', r.routeId)"
    >
      <strong>{{ r.label }}</strong>
      <span class="muted">（{{ r.view === 'front' ? '正视图' : '侧视图' }}可见卡点）</span>
      <span v-if="r.feasible" class="step-tag ok" style="margin-left: 6px">可做</span>

      <div
        v-for="(g, gi) in r.groups"
        :key="gi"
        class="cond-group"
        :class="groupState(g).met ? 'met' : 'unmet'"
      >
        <span class="logic">{{ g.length > 1 ? '二选一' : '必须先拆' }}</span>
        {{ groupState(g).text }}
        <span v-if="!groupState(g).met">
          —— 当前{{ g[0].partName }}为{{ STATE_LABEL[g[0].currentState] }}，差这一项
        </span>
      </div>
    </div>

    <div v-if="evaluation.warnings.length" class="alert warn">
      <strong>装回提前预警：</strong>
      <ul class="tight">
        <li v-for="(w, i) in evaluation.warnings" :key="i">{{ w }}</li>
      </ul>
    </div>

    <div class="part-actions">
      <button class="primary" :disabled="!evaluation.feasible" @click="emit('execute', mainKind, chosenRoute?.routeId)">
        实际{{ ACTION_LABEL[mainKind] }}
      </button>
      <button @click="emit('try', mainKind)">试试看（不动柜子）</button>
      <button @click="emit('enqueue', mainKind, chosenRoute?.routeId)">
        排入试走队列
      </button>
    </div>

    <p class="muted">
      「试试看」只检查条件：没满足时会列出这一步差什么，柜子保持原样；
      「排入队列」即使当前不可行也能排，用来试一串动作里谁先卡住。
    </p>
  </div>
</template>
