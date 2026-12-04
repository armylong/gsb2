<script setup lang="ts">
import { computed } from 'vue'
import { LAYER_LABEL, type Operation, type PanelStore } from '../panelStore'

const props = defineProps<{ store: PanelStore }>()

const ops = computed(() => props.store.state.operations)
const last = computed(() => ops.value[0] as Operation | undefined)

function innerSteps(op: Operation) {
  return op.steps.filter((s) => s.layerId === 'shell' || s.layerId === 'control')
}
function outerSteps(op: Operation) {
  return op.steps.filter((s) => s.layerId === 'panel' || s.layerId === 'card')
}
function differs(op: Operation) {
  return op.cardName === '组件卡片' && innerSteps(op).length !== outerSteps(op).length
}
</script>

<template>
  <div class="log">
    <div class="log-head">
      <h3>操作记录</h3>
      <button v-if="ops.length" @click="store.state.operations = []">清空记录</button>
    </div>

    <div v-if="last" class="inspector">
      <h4>刚才点到的内部部件</h4>
      <p>
        <code>{{ last.targetDesc }}</code>
      </p>
      <p class="path">传递路径：{{ last.pathDesc.join(' → ') }}</p>
    </div>

    <div class="activations" v-if="ops.length">
      <h4>最终激活的对象</h4>
      <ul>
        <li v-for="op in ops" :key="'act' + op.id">
          第{{ op.id }}次（{{ op.input }}）：{{ op.activated || '—' }}
        </li>
      </ul>
    </div>

    <details
      v-for="op in ops"
      :key="op.id"
      class="op"
      :open="op.id === store.state.selectedOpId"
    >
      <summary @click="store.state.selectedOpId = op.id">
        第{{ op.id }}次 · {{ op.input }} · {{ op.cardName }} · {{ op.time }}
        <span v-if="differs(op)" class="badge-warn">里外报告不一致</span>
      </summary>

      <table class="steps">
        <thead>
          <tr>
            <th>#</th>
            <th>阶段</th>
            <th>层</th>
            <th>说明</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in op.steps" :key="s.order">
            <td>{{ s.order }}</td>
            <td>{{ s.phase }}</td>
            <td>{{ LAYER_LABEL[s.layerId] }}</td>
            <td>{{ s.notes.join('；') }}</td>
          </tr>
        </tbody>
      </table>

      <div class="defaults">
        <strong>默认动作 / 结果：</strong>
        <ul>
          <li v-for="(a, i) in op.defaultActions" :key="i">{{ a }}</li>
        </ul>
      </div>

      <details v-if="op.cardName === '组件卡片'" class="compare">
        <summary>展开对照：独立组件里外听到的报告</summary>
        <div class="compare-cols">
          <div>
            <h5>组件内听到（外壳 / 控件层）</h5>
            <ol v-if="innerSteps(op).length">
              <li v-for="s in innerSteps(op)" :key="s.order">
                {{ s.phase }} · {{ LAYER_LABEL[s.layerId] }}
                <template v-if="s.notes.length">（{{ s.notes.join('；') }}）</template>
              </li>
            </ol>
            <p v-else>什么也没听到</p>
          </div>
          <div>
            <h5>组件外听到（卡片 / 面板层）</h5>
            <ol v-if="outerSteps(op).length">
              <li v-for="s in outerSteps(op)" :key="s.order">
                {{ s.phase }} · {{ LAYER_LABEL[s.layerId] }}
                <template v-if="s.notes.length">（{{ s.notes.join('；') }}）</template>
              </li>
            </ol>
            <p v-else>什么也没听到</p>
          </div>
        </div>
      </details>
    </details>

    <p v-if="!ops.length" class="hint">
      还没有记录。用鼠标点、或 Tab 聚焦按钮后按 Enter / 空格，快速连点也会分成各自的一次。
    </p>
  </div>
</template>
