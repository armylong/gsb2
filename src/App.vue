<script setup lang="ts">
import { nextTick, ref } from 'vue'
import AddressBlock from './components/AddressBlock.vue'
import { formatById } from './address/formats'
import type { ConfirmedAddress } from './address/types'

interface BlockExpose {
  currentPayload: () => ConfirmedAddress
  importAddress: (p: ConfirmedAddress) => void
  reset: () => void
}

const outbound = ref<BlockExpose | null>(null)
const returned = ref<BlockExpose | null>(null)

function copyOutboundToReturn() {
  const p = outbound.value?.currentPayload()
  if (p) returned.value?.importAddress(p)
}
function copyReturnToOutbound() {
  const p = returned.value?.currentPayload()
  if (p) outbound.value?.importAddress(p)
}

/** 打印只渲染最终确认过的值 */
const printJob = ref<ConfirmedAddress | null>(null)
const printRows = ref<string[]>([])

async function onPrint(p: ConfirmedAddress) {
  printJob.value = p
  const fmt = formatById(p.formatId)
  printRows.value = fmt.labelLines.map((keys) =>
    keys
      .map((k) => {
        const v = (p.values[k] ?? '').trim()
        if (!v) return null
        return (fmt.fields.find((f) => f.key === k)?.labelPrefix ?? '') + v
      })
      .filter(Boolean)
      .join('，'),
  )
  await nextTick()
  window.print()
}
</script>

<template>
  <main class="page">
    <h1>虚构展品寄回 · 地址录入练习</h1>
    <p class="intro">
      同一个组件用在寄出与退回两份假表单里。可以互相复制当前地址后继续各自编辑，也可以各自重置互不影响。
    </p>

    <div class="copy-bar">
      <button type="button" @click="copyOutboundToReturn">复制寄出地址 → 退回</button>
      <button type="button" @click="copyReturnToOutbound">复制退回地址 → 寄出</button>
      <button type="button" @click="outbound?.reset()">重置寄出</button>
      <button type="button" @click="returned?.reset()">重置退回</button>
    </div>

    <div class="forms">
      <AddressBlock ref="outbound" title="寄出登记（假表单 A）" @print="onPrint" />
      <AddressBlock ref="returned" title="退回登记（假表单 B）" @print="onPrint" />
    </div>
  </main>

  <!-- 打印专用区域：只含最终确认过的值 -->
  <div v-if="printJob" class="print-area">
    <div class="print-label">
      <p class="print-head">展品邮寄邮签 · {{ printJob.formatName }}</p>
      <p v-for="(row, i) in printRows" :key="i" class="print-line">{{ i + 1 }}. {{ row }}</p>
    </div>
  </div>
</template>

<style>
body { margin: 0; background: #f6f8fa; font-family: -apple-system, 'PingFang SC', 'Segoe UI', sans-serif; color: #1f2328; }
.page { max-width: 1200px; margin: 0 auto; padding: 24px; }
h1 { font-size: 22px; }
.intro { color: #57606a; font-size: 14px; }
.copy-bar { display: flex; gap: 8px; margin: 12px 0 16px; }
.copy-bar button { padding: 6px 14px; border: 1px solid #d0d7de; border-radius: 6px; background: #fff; cursor: pointer; }
.forms { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
@media (max-width: 960px) { .forms { grid-template-columns: 1fr; } }

.print-area { display: none; }
@media print {
  .page { display: none; }
  .print-area { display: block; }
  .print-label { border: 3px double #000; padding: 24px; width: 320px; font-family: ui-monospace, monospace; }
  .print-head { font-weight: 700; border-bottom: 1px solid #000; padding-bottom: 8px; }
  .print-line { margin: 6px 0; word-break: break-all; }
}
</style>
