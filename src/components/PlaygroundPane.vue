<script setup lang="ts">
import { computed, nextTick, provide, ref, shallowRef, watch } from 'vue'
import ConfigPanel from './ConfigPanel.vue'
import NormalCard from './NormalCard.vue'
import WrappedCard from './WrappedCard.vue'
import LinkCard from './LinkCard.vue'
import OperationLog from './OperationLog.vue'
import { EventRecorder } from '../lib/recorder'
import { useLayerBindings } from '../lib/useLayerBindings'
import { replayLast } from '../lib/replay'
import { PaneContextKey } from '../lib/paneContext'
import {
  cloneConfigs,
  defaultLayerConfigs,
  PRESETS,
  type LayerConfig,
  type LayerConfigs,
  type LayerId,
  type Preset,
} from '../types'

const props = defineProps<{
  paneId: string
  title: string
  clipboard: { value: LayerConfigs | null }
}>()

const emit = defineEmits<{
  toast: [message: string]
}>()

const paneRoot = ref<HTMLElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)

const configs = ref<LayerConfigs>(defaultLayerConfigs())
const locked = ref(false)
const resetToken = ref(0)
const parkedCards = ref<Set<string>>(new Set())

const recorder = shallowRef(new EventRecorder(props.paneId, paneRoot, stageRef))
const { consumedByLayer } = useLayerBindings({
  paneId: props.paneId,
  paneRoot,
  configs,
  recorder: recorder.value,
  resetToken,
})

provide(PaneContextKey, {
  paneId: props.paneId,
  recorder: recorder.value,
  configs,
  locked,
  resetToken,
})

const canPaste = computed(() => props.clipboard.value !== null)
const records = computed(() => recorder.value.records.value)
const marks = computed(() => recorder.value.marks.value)

function updateLayer(layer: LayerId, patch: Partial<LayerConfig>): void {
  if (locked.value) return
  configs.value = {
    ...configs.value,
    [layer]: { ...configs.value[layer], ...patch },
  }
}

function applyPreset(preset: Preset): void {
  if (locked.value) return
  configs.value = cloneConfigs(preset.configs)
  emit('toast', `已套用预设「${preset.name}」`)
}

function copyConfigs(): void {
  props.clipboard.value = cloneConfigs(configs.value)
  emit('toast', `配置已复制，可到另一台粘贴`)
}

function pasteConfigs(): void {
  if (locked.value || !props.clipboard.value) return
  configs.value = cloneConfigs(props.clipboard.value)
  emit('toast', '已粘贴另一台的配置，本台原有记录保留不变')
}

function replay(kind: 'replay-pointer' | 'replay-keyboard'): void {
  const selector = recorder.value.lastSelector
  if (!selector) {
    emit('toast', '还没有可重演的操作')
    return
  }
  const result = replayLast(selector, kind)
  emit('toast', result.message)
}

function moveCard(name: string): void {
  const next = new Set(parkedCards.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  parkedCards.value = next
}

const isNormalParked = computed(() => parkedCards.value.has('普通卡片'))
const isWrappedParked = computed(() => parkedCards.value.has('包裹卡片'))
const isLinkParked = computed(() => parkedCards.value.has('链接卡片'))

/**
 * 移走 / 放回：用原生 appendChild 移动同一个 DOM 节点（不是 v-if 重建）。
 * 节点上的事件监听器、once 消耗状态都会原样保留——这正是要验证的浏览器行为。
 */
const slotNormal = ref<HTMLElement | null>(null)
const slotWrapped = ref<HTMLElement | null>(null)
const slotLink = ref<HTMLElement | null>(null)
const parkingEl = ref<HTMLElement | null>(null)

const cardSlots = {
  普通卡片: slotNormal,
  包裹卡片: slotWrapped,
  链接卡片: slotLink,
} as const

watch(
  parkedCards,
  () => {
    const parking = parkingEl.value
    if (!parking) return
    for (const name of ['普通卡片', '包裹卡片', '链接卡片'] as const) {
      // 卡片可能在插槽里，也可能已被挪到停放区；按 data-name 全局找到这个节点
      const card = paneRoot.value?.querySelector(`[data-name="${name}"]`) ?? null
      if (!(card instanceof HTMLElement)) continue
      const slot = cardSlots[name].value
      const destination = parkedCards.value.has(name) ? parking : slot
      if (destination && card.parentElement !== destination) destination.appendChild(card)
    }
  },
  { deep: true, flush: 'post' },
)

/**
 * 恢复到起始样例：保留当前层配置，但重建所有 DOM 监听（once 重新可用）、
 * 清空记录、卡片全部放回。配置本身可随时用「全默认冒泡」预设还原。
 */
async function resetAll(): Promise<void> {
  locked.value = false
  parkedCards.value = new Set()
  recorder.value.clearRecords()
  // bump token 触发 :key 重建卡片 DOM；绑定 watcher（flush:post）会在新 DOM
  // 挂载后重建监听，MutationObserver 再给全新节点补挂，once 随之重新可用
  resetToken.value += 1
  await nextTick()
  await nextTick()
  emit('toast', '已恢复起始样例：节点与监听重建，once 重新可用（层配置保留）')
}

function clearLogs(): void {
  recorder.value.clearRecords()
  emit('toast', '操作记录已清空，配置与监听不变')
}

function onOpen(detail: { source: string }): void {
  emit('toast', `📂 ${detail.source} 打开了详情`)
}

function onToggleFav(fav: boolean): void {
  emit('toast', fav ? '★ 父组件收到收藏（emit）' : '☆ 父组件收到取消收藏（emit）')
}
</script>

<template>
  <section ref="paneRoot" class="pane" :data-pane="props.paneId">
    <header class="pane-head">
      <h2>{{ props.title }}</h2>
      <div class="pane-toolbar" data-ui>
        <button
          type="button"
          class="btn-mini"
          :class="{ 'btn-locked': locked }"
          @click="locked = !locked"
        >
          {{ locked ? '🔒 已定住（点击解锁）' : '📌 定住配置' }}
        </button>
        <button type="button" class="btn-mini" @click="replay('replay-pointer')">
          🔁 指针重演上次操作
        </button>
        <button type="button" class="btn-mini" @click="replay('replay-keyboard')">
          🔁 键盘重演上次操作
        </button>
        <button type="button" class="btn-mini" @click="clearLogs">清空记录</button>
        <button type="button" class="btn-mini btn-reset" @click="resetAll">↺ 恢复起始样例</button>
      </div>
    </header>

    <ConfigPanel
      :configs="configs"
      :locked="locked"
      :consumed-by-layer="consumedByLayer"
      :presets="PRESETS"
      :can-paste="canPaste"
      @update="updateLayer"
      @preset="applyPreset"
      @copy="copyConfigs"
      @paste="pasteConfigs"
    />

    <div ref="stageRef" class="stage" data-layer="stage" data-name="舞台">
      <p class="stage-hint">
        舞台层（data-layer="stage"）。真实点击卡片与按钮；也可 Tab 聚焦后按
        Enter / Space 做键盘操作。圆点是最近 12 次的点击位置。
      </p>

      <!-- 卡片始终由 Vue 渲染在插槽里；移走时用原生 appendChild 挪到停放区（同一 DOM 节点）。
           恢复起始样例不改 DOM，只由绑定模块 abort 后重挂监听并清 once 标记 -->
      <div class="cards-row">
        <div ref="slotNormal" class="card-slot" data-slot="normal">
          <NormalCard :parked="isNormalParked" @open="onOpen" @move="moveCard('普通卡片')" />
        </div>
        <div ref="slotWrapped" class="card-slot" data-slot="wrapped">
          <WrappedCard
            :parked="isWrappedParked"
            @open="onOpen"
            @toggle-fav="onToggleFav"
            @move="moveCard('包裹卡片')"
          />
        </div>
        <div ref="slotLink" class="card-slot" data-slot="link">
          <LinkCard :parked="isLinkParked" @open="onOpen" @move="moveCard('链接卡片')" />
        </div>
      </div>

      <div class="click-layer" aria-hidden="true">
        <span
          v-for="m in marks"
          :key="m.opId"
          class="click-mark"
          :class="{ 'click-mark-replay': m.kind.startsWith('replay') }"
          :style="{ left: m.x + 'px', top: m.y + 'px' }"
        >
          <span class="click-dot"></span>
          <span class="click-op">#{{ m.opId }}</span>
        </span>
      </div>
    </div>

    <div ref="parkingEl" class="parking" :data-parking="props.paneId" data-ui>
      <h4>临时停放区（同一 DOM 节点被移到这里，监听器与 once 消耗状态保留）</h4>
      <p v-if="parkedCards.size === 0" class="parking-empty">
        空的。点卡片右上角「移走 ⇄」，再点停放区里的按钮放回原位。
      </p>
      <div v-for="name in [...parkedCards]" :key="name" class="parking-row">
        <span>{{ name }} 已移走</span>
        <button type="button" class="btn-mini" @click="moveCard(name)">放回原位 ⇄</button>
      </div>
    </div>

    <OperationLog :records="records" />
  </section>
</template>
