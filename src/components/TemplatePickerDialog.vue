<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BaseDialog from './BaseDialog.vue'
import ConfirmDialog from './ConfirmDialog.vue'

const props = defineProps<{
  open: boolean
  /** 演示提示区的开关: 强制让主框入口在应用后消失 */
  forceHideEntry: boolean
}>()

const emit = defineEmits<{
  close: []
  apply: [payload: { label: string; hideEntry: boolean }]
}>()

interface TemplateOption {
  id: string
  label: string
  desc: string
}

const OPTIONS: TemplateOption[] = [
  { id: 'urgent', label: '加急处理（24 小时内）', desc: '仓库优先备货, 客服全程跟进' },
  { id: 'inspect', label: '到货前质检', desc: '出库前增加一道人工质检并拍照' },
  { id: 'gift', label: '礼品包装', desc: '加厚礼盒与手写卡片, 不含价格单' },
  {
    id: 'none',
    label: '不需要特殊要求',
    desc: '应用后主框里的「特殊要求」入口会被收掉, 用于演示入口消失后的焦点落点',
  },
]

const search = ref('')
const selected = ref<string>('urgent')
/** 打开本框时的快照, 与当前值不一致即为「未保存改动」 */
let snapshot = { search: '', selected: 'urgent' }
const confirmOpen = ref(false)
const baseRef = ref<InstanceType<typeof BaseDialog> | null>(null)

const dirty = computed(
  () => search.value !== snapshot.search || selected.value !== snapshot.selected,
)

const filtered = computed(() =>
  OPTIONS.filter(
    (o) => o.label.includes(search.value) || o.desc.includes(search.value),
  ),
)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    // post 时机: 等 BaseDialog 的 post watcher 先跑完(它可能把本框关掉),
    // 且 DOM 已更新, 此时拍下的才是本次打开的真实初始状态
    snapshot = { search: search.value, selected: selected.value }
    confirmOpen.value = false
  },
  { flush: 'post' },
)

/**
 * Esc / 遮罩 / 叉 关闭时先问一层。
 * 返回 false 会让 BaseDialog 取消本次关闭并放开重入锁,
 * 因此确认框打开期间连按 Esc 也只会作用在确认框这一层。
 */
function beforeClose(): boolean {
  if (!dirty.value) return true
  confirmOpen.value = true
  return false
}

function keepEditing(): void {
  confirmOpen.value = false
}

function discardAndClose(): void {
  // 放弃: 回到打开时的快照, 再依次关掉确认框和本框。
  // 走 BaseDialog.forceClose 释放重入锁, 否则下次重开后 Esc 会被吞掉
  search.value = snapshot.search
  selected.value = snapshot.selected
  confirmOpen.value = false
  baseRef.value?.forceClose()
}

function applySelection(): void {
  const opt = OPTIONS.find((o) => o.id === selected.value)
  if (!opt) return
  // 显式保存不走脏检查; 入口消失有两条路径: 选了「不需要」或提示区强制开关
  emit('apply', {
    label: opt.label,
    hideEntry: opt.id === 'none' || props.forceHideEntry,
  })
  emit('close')
}
</script>

<template>
  <BaseDialog
    ref="baseRef"
    :open="open"
    kind="子框"
    title="选择要求模板"
    :before-close="beforeClose"
    @close="emit('close')"
  >
    <div class="form-row">
      <label for="tpl-search">搜索模板</label>
      <input
        id="tpl-search"
        v-model="search"
        type="search"
        placeholder="输入关键词过滤"
        data-autofocus
      />
    </div>

    <fieldset class="option-list">
      <legend>模板列表（改了不应用就关闭, 会触发未保存确认）</legend>
      <label v-for="opt in filtered" :key="opt.id" class="option-item">
        <input v-model="selected" type="radio" name="tpl" :value="opt.id" />
        <span>
          <strong>{{ opt.label }}</strong>
          <small>{{ opt.desc }}</small>
        </span>
      </label>
      <p v-if="filtered.length === 0" class="empty-tip">没有匹配的模板</p>
    </fieldset>

    <ConfirmDialog
      :open="confirmOpen"
      title="有未保存的改动"
      message="模板选择或搜索条件还没有应用。继续编辑会保留改动, 放弃则恢复到打开时的状态。"
      cancel-text="继续编辑"
      confirm-text="放弃改动并关闭"
      danger
      @close="keepEditing"
      @confirm="discardAndClose"
    />

    <template #footer>
      <button type="button" class="btn" @click="emit('close')">取消</button>
      <button type="button" class="btn btn-primary" @click="applySelection">
        应用模板
      </button>
    </template>
  </BaseDialog>
</template>
