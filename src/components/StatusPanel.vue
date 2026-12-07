<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useDialogStack } from '../lib/dialogStack'
import { getLockedScrollY } from '../lib/scrollLock'

const { layers } = useDialogStack()

const props = defineProps<{
  forceHideEntry: boolean
}>()
const emit = defineEmits<{
  'update:forceHideEntry': [value: boolean]
}>()

// ---- 不抢焦点的状态观察: 定时轮询只读信息, 不触发任何 focus() ----
const pageScrollY = ref(window.scrollY)
const activeTag = ref('')
let timer: number | undefined

function refresh(): void {
  pageScrollY.value = layers.length > 0 ? getLockedScrollY() : window.scrollY
  const el = document.activeElement
  activeTag.value =
    el instanceof HTMLElement
      ? el.tagName.toLowerCase() +
        (el.getAttribute('aria-label')
          ? `（${el.getAttribute('aria-label')}）`
          : el.id
            ? `（#${el.id}）`
            : el.classList[0]
              ? `（.${el.classList[0]}）`
              : '')
      : 'body'
}

onMounted(() => {
  timer = window.setInterval(refresh, 250)
})
onBeforeUnmount(() => {
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <aside class="status-panel" aria-label="对话框状态演示区">
    <h2>演示提示区（不抢焦点）</h2>

    <div class="status-block">
      <h3>当前打开的层（{{ layers.length }}）</h3>
      <ol v-if="layers.length" class="layer-list">
        <li v-for="(layer, i) in layers" :key="layer.id">
          <span class="layer-index">{{ i + 1 }}</span>
          <span class="layer-kind">{{ layer.kind }}</span>
          <span class="layer-title">{{ layer.title }}</span>
          <em v-if="i === layers.length - 1" class="layer-top">最上层 · 接管键盘</em>
        </li>
      </ol>
      <p v-else class="muted">暂无打开的对话框</p>
    </div>

    <div class="status-block">
      <h3>页面阅读位置</h3>
      <p class="muted">
        打开时锁定的 scrollY：<strong>{{ pageScrollY }}px</strong>
        <br />全部关闭后应回到同一位置
      </p>
    </div>

    <div class="status-block">
      <h3>当前焦点元素</h3>
      <p class="muted"><strong>{{ activeTag }}</strong>（仅展示，本面板从不主动聚焦）</p>
    </div>

    <div class="status-block">
      <h3>复现「关闭时原入口消失」</h3>
      <label class="switch-row">
        <input
          type="checkbox"
          :checked="props.forceHideEntry"
          @change="emit('update:forceHideEntry', ($event.target as HTMLInputElement).checked)"
        />
        强制收掉主框的特殊要求入口
      </label>
      <p class="muted small">
        开启后，在子框点「应用模板」，主框入口会被移除；关闭子框后焦点应落到备注栏。
        不开开关时，在子框选择「不需要特殊要求」也能触发同样效果。
      </p>
    </div>
  </aside>
</template>
