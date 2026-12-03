<script setup lang="ts">
import { computed, ref } from 'vue'
import type { OperationRecord } from '../types'

const props = defineProps<{
  records: OperationRecord[]
}>()

const expanded = ref<number[]>([])

function toggle(id: number): void {
  const cur = expanded.value
  expanded.value = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
}

const kindLabel: Record<OperationRecord['kind'], string> = {
  pointer: '🖱️ 指针',
  keyboard: '⌨️ 键盘',
  'replay-pointer': '🔁 指针重演',
  'replay-keyboard': '🔁 键盘重演',
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false }) +
    '.' + String(at % 1000).padStart(3, '0')
}

const phaseLabel = {
  capture: '捕获',
  target: '目标',
  bubble: '冒泡',
} as const

const invocationColor: Record<string, string> = {
  'dom-listener': 'inv-dom',
  'vue-emit': 'inv-emit',
  'business-handler': 'inv-biz',
}

const hasEmits = computed(() => (r: OperationRecord) =>
  r.invocations.some((i) => i.kind === 'vue-emit'),
)
</script>

<template>
  <section class="op-log" data-ui>
    <h3>操作记录（每次点击独立一条，快速连点不合并）</h3>
    <p v-if="props.records.length === 0" class="empty-tip">
      还没有操作。去上面点一张卡片，或用 Tab + Enter/Space 试试键盘操作。
    </p>

    <article
      v-for="r in props.records"
      :key="r.id"
      class="op-card"
      :class="{ 'op-replay': r.isReplay }"
    >
      <header class="op-head" @click="toggle(r.id)">
        <span class="op-id">#{{ r.id }}</span>
        <span class="op-kind">{{ kindLabel[r.kind] }}</span>
        <span class="op-target" title="最终激活的对象（event.target）">
          激活：{{ r.targetLabel }}
        </span>
        <span class="op-part" title="点到的内部部件">内部部件：{{ r.innerPart }}</span>
        <span class="op-time">{{ timeOf(r.at) }}</span>
        <span class="op-chevron">{{ expanded.includes(r.id) ? '▾' : '▸' }}</span>
      </header>

      <div v-if="expanded.includes(r.id)" class="op-body">
        <!-- 传播路径图 -->
        <div class="flow">
          <h4>事件传播路径（外层 → 里层 → 返回外层）</h4>
          <ol class="flow-list">
            <li
              v-for="(node, idx) in r.path"
              :key="idx"
              class="flow-node"
              :class="{
                'flow-target': node.isTarget,
                'flow-internal': node.layer === 'component-internal',
              }"
            >
              <span class="flow-index">{{ idx + 1 }}</span>
              <span class="flow-label">{{ node.label }}</span>
              <span v-if="node.isTarget" class="flow-badge">target</span>
              <span v-if="node.layer === 'component-internal'" class="flow-badge flow-badge-internal">
                组件内部
              </span>
            </li>
          </ol>
          <div class="flow-legend">
            <span>↓ 捕获阶段沿此顺序向下</span>
            <span>↑ 冒泡阶段沿此顺序向上</span>
          </div>
        </div>

        <!-- 监听执行顺序 -->
        <div class="invocations">
          <h4>实际运行的处理（按执行先后）</h4>
          <ol v-if="r.invocations.length" class="inv-list">
            <li
              v-for="inv in r.invocations"
              :key="inv.order"
              class="inv-item"
              :class="invocationColor[inv.kind]"
            >
              <span class="inv-order">{{ inv.order }}</span>
              <span class="inv-phase" :data-phase="inv.phase">{{ phaseLabel[inv.phase] }}</span>
              <span class="inv-where">{{ inv.currentTarget }}</span>
              <span v-if="inv.note" class="inv-note">{{ inv.note }}</span>
              <span v-if="r.stoppedBy === 'layer' && r.stoppedAtOrder === inv.order" class="inv-stop">
                ⛔ 配置层在此截断，后续层不再收到
              </span>
            </li>
          </ol>
          <p v-else class="empty-tip">没有任何配置层的监听运行（可能监听已被 once 耗尽）。</p>
          <p v-if="r.stoppedBy === 'internal'" class="inv-stop inv-stop-line">
            ⛔ 组件 / 业务内部在此调用 stopPropagation（第 {{ r.stoppedAtOrder }} 步之后），外层配置监听不再收到
          </p>
        </div>

        <!-- 独立组件：DOM 报告 vs emit 报告对照 -->
        <div v-if="hasEmits(r)" class="emit-compare">
          <h4>独立组件内外对照</h4>
          <div class="compare-grid">
            <div>
              <h5>组件内部听到的</h5>
              <ul>
                <li>DOM 监听（含内部根节点与内部按钮）</li>
                <li>组件自身状态变更（收藏 / 打开计数）</li>
              </ul>
            </div>
            <div>
              <h5>父组件从外部听到的</h5>
              <ul>
                <li>
                  <code>emit("open" / "toggleFav")</code>：走 Vue 组件树，
                  <strong>不出现在 DOM 传播路径里</strong>，stopPropagation 也拦不住
                </li>
                <li>父组件若想拦，只能在组件内部处理，不能靠外层 DOM 监听</li>
              </ul>
            </div>
          </div>
        </div>

        <!-- 业务结果与默认动作 -->
        <div class="results">
          <h4>业务处理与默认动作</h4>
          <ul v-if="r.business.length" class="biz-list">
            <li v-for="(b, i) in r.business" :key="i">
              <strong>{{ b.label }}</strong>：{{ b.detail }}
            </li>
          </ul>
          <ul v-else class="biz-list"><li>本次无业务处理</li></ul>
          <p v-if="r.targetLabel.includes('链接')" class="default-action">
            <template v-if="r.defaultNavPrevented">
              🚫 默认动作（hash 导航）<strong>被 preventDefault 取消</strong>，hash 未变化
            </template>
            <template v-else-if="r.defaultNavHappened">
              ✅ 默认动作（hash 导航）已发生 → <code>{{ r.defaultNavUrl }}</code>
            </template>
            <template v-else>
              ⏳ 默认动作未检测到（导航可能被浏览器策略延迟）
            </template>
          </p>
        </div>
      </div>
    </article>
  </section>
</template>
