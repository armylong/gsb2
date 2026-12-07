<script setup lang="ts">
import { computed } from 'vue'
import { rectName } from '../engine/fill'
import type { useWorkbook } from '../state/workbook'

const props = defineProps<{ wb: ReturnType<typeof useWorkbook> }>()
const wb = props.wb
const p = computed(() => wb.preview.value)
const targets = computed(() => p.value?.plan.targets ?? [])

const counts = computed(() => p.value?.plan.counts)
const newCycleRisk = computed(() => {
  if (!p.value) return false
  return p.value.sim.afterCycleCount > wb.report.value.cycles.length
})

function classOfTarget(t: { offSheet: string | null; overwrite: boolean; emptySource: boolean; copySource: string | null; emptyRefs: string[] }): string {
  if (t.offSheet) return 'row-off'
  if (t.emptySource) return 'row-clear'
  if (t.copySource) return 'row-copy'
  if (t.overwrite) return 'row-overwrite'
  if (t.emptyRefs.length) return 'row-emptyref'
  return 'row-ok'
}

function resultOf(key: string): string {
  return p.value?.sim.display.get(key) ?? ''
}

function onApply(): void {
  wb.hoverTargetKey.value = null
  wb.applyFillNow()
}

function close(): void {
  wb.hoverTargetKey.value = null
  wb.cancelFill()
}
</script>

<template>
  <section v-if="p" class="panel fill-panel">
    <header class="panel-head">
      <div>
        <h2>填充预览</h2>
        <p class="sub">
          源 <code>{{ rectName(p.plan.sourceRect) }}</code>
          <span class="arrow"> → </span>
          目标 <code>{{ rectName(p.plan.targetRect) }}</code>
          · {{ p.plan.summary }}
        </p>
      </div>
      <div class="fill-actions">
        <button class="ghost" @click="close">Esc 取消</button>
        <button class="primary" :disabled="p.plan.writeCount === 0" @click="onApply">
          Enter 应用填充
        </button>
      </div>
    </header>

    <div class="legend">
      <span class="pill row-ok">正常写入</span>
      <span class="pill row-overwrite">会覆盖原内容</span>
      <span class="pill row-emptyref">引用了空格</span>
      <span class="pill row-off">越过纸边</span>
      <span class="pill row-copy">源格是数字/文字</span>
      <span class="pill row-clear">源格为空</span>
    </div>

    <p v-if="newCycleRisk" class="risk">
      ⚠ 这次填充会让结果里出现环形引用，应用后右侧会指出绕成圈的格子。
    </p>

    <div class="lookup-line">
      <span class="hint">
        鼠标移到某一行，网格上对应的目标格会描边；源格用虚线框标出。
        逐条「源公式 → 目标公式」的完整对照也可以在核对单第二节里导出。
      </span>
    </div>

    <div class="target-table-wrap">
      <table class="target-table">
        <thead>
          <tr>
            <th>目标格</th>
            <th>取自源格</th>
            <th>偏移</th>
            <th>将写入的公式</th>
            <th>预告结果</th>
            <th>情况</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="t in targets"
            :key="t.key"
            :class="[classOfTarget(t), { active: wb.hoverTargetKey.value === t.key }]"
            @mouseenter="wb.hoverTargetKey.value = t.key"
            @mouseleave="wb.hoverTargetKey.value = null"
          >
            <td class="mono">{{ t.key }}</td>
            <td class="mono">{{ t.sourceKey }}</td>
            <td class="mono">↓{{ t.dr }} →{{ t.dc }}</td>
            <td class="mono formula">{{ t.formula || '—' }}</td>
            <td class="mono result">{{ resultOf(t.key) || '—' }}</td>
            <td class="note">{{ t.note }}</td>
          </tr>
          <tr v-if="targets.length === 0">
            <td colspan="6" class="empty">目标区没有新格子</td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="fill-foot">
      <span v-if="counts">
        可写入 {{ counts.write }} · 覆盖 {{ counts.overwrite }} · 越界 {{ counts.offSheet }} ·
        清空 {{ counts.emptySource }} · 照抄 {{ counts.copyNumber }} · 引用空格 {{ counts.emptyRef }}
      </span>
      <span class="key-hint">键盘：方向键扩/缩，Enter 应用，Esc 取消</span>
    </footer>
  </section>
</template>
