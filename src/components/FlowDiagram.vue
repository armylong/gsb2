<script setup lang="ts">
import { computed } from 'vue'
import { LAYER_LABEL, type LayerId, type Operation } from '../panelStore'

const props = defineProps<{ op?: Operation }>()

function chip(layerId: LayerId, phases: string[]) {
  const op = props.op
  const steps = op ? op.steps.filter((s) => s.layerId === layerId && phases.includes(s.phase)) : []
  return {
    label: LAYER_LABEL[layerId],
    ran: steps.length > 0,
    stopped: steps.some((s) => s.notes.some((n) => n.includes('阻止继续传递'))),
  }
}

const captureChips = computed(() => (props.op?.chain ?? []).map((l) => chip(l, ['捕获', '目标'])))
const bubbleChips = computed(() =>
  [...(props.op?.chain ?? [])].reverse().map((l) => chip(l, ['冒泡', '目标'])),
)
</script>

<template>
  <div class="flow" v-if="op">
    <h3>处理顺序（第 {{ op.id }} 次操作 · {{ op.cardName }} · {{ op.input }}）</h3>
    <div class="lane">
      <span class="lane-name">捕获 ⬇ 从外到里</span>
      <template v-for="(c, i) in captureChips" :key="'cap' + i">
        <span v-if="i" class="arrow">→</span>
        <span class="chip" :class="{ ran: c.ran, stopped: c.stopped }">
          {{ c.label }}
          <em v-if="c.stopped">✋</em>
          <em v-else-if="c.ran">✓</em>
          <em v-else>✗</em>
        </span>
      </template>
    </div>
    <div class="lane">
      <span class="lane-name">冒泡 ⬆ 从里回外</span>
      <template v-for="(c, i) in bubbleChips" :key="'bub' + i">
        <span v-if="i" class="arrow">→</span>
        <span class="chip" :class="{ ran: c.ran, stopped: c.stopped }">
          {{ c.label }}
          <em v-if="c.stopped">✋</em>
          <em v-else-if="c.ran">✓</em>
          <em v-else>✗</em>
        </span>
      </template>
    </div>
    <p class="hint">✓ 这一层运行了　✗ 没收到　✋ 在这一层被阻止继续传递</p>
  </div>
  <div class="flow empty" v-else>还没有操作。用鼠标点一张卡片里的按钮，或 Tab 聚焦后按 Enter / 空格。</div>
</template>
