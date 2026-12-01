<script setup lang="ts">
import { store } from '../store/review'
import type { RaceDef } from '../types'
import Icon from './Icon.vue'

defineProps<{ race: RaceDef }>()
</script>

<template>
  <section class="guide-banner" :class="{ collapsed: !store.ui.guideOpen }">
    <div class="guide-head" @click="store.ui.guideOpen = !store.ui.guideOpen">
      <Icon name="flag" :size="17" />
      <h2>复核场景指引 · {{ race.name }}</h2>
      <span class="scene-tag">{{ race.scenarioTitle }}</span>
      <span class="guide-toggle">{{ store.ui.guideOpen ? '收起 ▲' : '展开 ▼' }}</span>
    </div>
    <div v-if="store.ui.guideOpen" class="guide-body">
      <p class="guide-step" style="grid-column: 1 / -1; margin: 0">
        <span class="n">!</span>
        <span>{{ race.scenarioBrief }}</span>
      </p>
      <div class="guide-step">
        <span class="n">1</span>
        <span>左侧按泳道展示<b>出发 / 折返 / 终点</b>节点；右侧原始信号严格按<b>接收顺序</b>排列。迟到包（如 <code>RAW-A-018</code>，接收 #18 但比赛时间 28.360）只会按时间归位到对应趟次，原始顺序不动。</span>
      </div>
      <div class="guide-step">
        <span class="n">2</span>
        <span>点开任一节点：挨得很近的双信号会标<b>疑似重复</b>；在候选列表选中另一条时，下方实时预览<b>后续趟次是否跟着改派</b>，确认后才落库。</span>
      </div>
      <div class="guide-step">
        <span class="n">3</span>
        <span>缺失节点用<b>补登</b>补齐，必须填原因与来源。试试填入 <code>-0.200</code>（早于出发）或 <code>25.000</code>（早于折返 29.140）会被拦截；同泳道其他正常段不受影响。</span>
      </div>
      <div class="guide-step">
        <span class="n">4</span>
        <span>原始信号行可<b>改派到其他泳道</b>，确认前先看两道受影响分段；已确认完赛的泳道结果变化后自动回到<b>待复核</b>，未受影响泳道仍显示有效成绩。</span>
      </div>
      <div class="guide-step">
        <span class="n">5</span>
        <span>每张泳道卡可<b>撤回最近一次操作</b>；跨泳道改派从任一侧撤回都会把两侧一起回滚。完成后用顶栏<b>导出复核清单 / 原始对账</b> CSV。</span>
      </div>
    </div>
  </section>
</template>
