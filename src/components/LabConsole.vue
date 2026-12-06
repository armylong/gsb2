<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import {
  clearReceipts,
  effectiveKbHeight,
  lab,
  type ReceiptStatus,
} from '../lab/labStore'
import { stageScreenEl, stageScrollerEl } from '../lab/stageContext'

let probeTimer: ReturnType<typeof setInterval> | null = null

const STATUS_META: Record<ReceiptStatus, { label: string; cls: string }> = {
  pending: { label: '进行中', cls: 'is-pending' },
  ok: { label: '成功', cls: 'is-ok' },
  failed: { label: '失败', cls: 'is-failed' },
  stale: { label: '已忽略', cls: 'is-stale' },
}

/**
 * 实时布局探针：直接测量底部主按钮（[data-sheet-continue]）相对模拟键盘顶边的位置，
 * 并用 elementFromPoint 验证按钮中心点真正命中的是按钮本身（而不是键盘/遮罩）。
 * 这就是题目核心问题“键盘弹起后继续键还能不能点到”的可观测答案。
 */
function runProbe(): void {
  const screen = stageScreenEl.value
  if (!screen) return
  const kb = effectiveKbHeight()
  const screenRect = screen.getBoundingClientRect()
  const scroller = stageScrollerEl.value
  const backgroundLocked = scroller ? getComputedStyle(scroller).overflowY === 'hidden' : false

  lab.probe.screenW = Math.round(screenRect.width)
  lab.probe.screenH = Math.round(screenRect.height)
  lab.probe.keyboardH = kb
  lab.probe.backgroundLocked = backgroundLocked

  const continueBtn = screen.querySelector<HTMLElement>('[data-sheet-continue]')
  const errorJumpBtn = screen.querySelector<HTMLElement>('[data-testid="error-jump-first"]')

  if (!continueBtn) {
    lab.probe.mode = errorJumpBtn ? 'errors' : 'closed'
    lab.probe.ok = false
    lab.probe.gap = null
    lab.probe.hitTag = ''
    return
  }

  const rect = continueBtn.getBoundingClientRect()
  const visibleBottom = screenRect.bottom - kb
  const gap = Math.round(visibleBottom - rect.bottom)
  const centerX = rect.left + rect.width / 2
  const centerY = rect.top + rect.height / 2
  const hit = document.elementFromPoint(centerX, centerY)
  const hitInside = Boolean(hit && (continueBtn.contains(hit) || hit === continueBtn))
  const covered = rect.bottom > visibleBottom + 1 || rect.top >= visibleBottom

  const hitClass = hit?.getAttribute('class') ?? ''
  const hitTag = hit
    ? `${hit.tagName.toLowerCase()}${hitClass ? `.${hitClass.split(/\s+/)[0]}` : ''}`
    : 'null'

  lab.probe.mode = 'actions'
  lab.probe.gap = gap
  lab.probe.hitTag = hitTag
  lab.probe.ok = !covered && hitInside && rect.width > 0
}

onMounted(() => {
  runProbe()
  probeTimer = setInterval(runProbe, 140)
})

onBeforeUnmount(() => {
  if (probeTimer) clearInterval(probeTimer)
})
</script>

<template>
  <aside class="console" aria-label="实验控制台">
    <section class="console-card probe-card">
      <h2 class="console-title">
        <span class="title-dot" />
        键位实时探针
      </h2>
      <div class="probe-status" :class="`probe-status--${lab.probe.mode === 'actions' && lab.probe.ok ? 'ok' : lab.probe.mode === 'errors' ? 'warn' : 'idle'}`">
        <template v-if="lab.probe.mode === 'actions' && lab.probe.ok">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.18" />
            <path d="M8 12.5l2.6 2.6L16 9.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          继续键可点到
        </template>
        <template v-else-if="lab.probe.mode === 'actions'">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.18" />
            <path d="M12 7v6m0 3v.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
          </svg>
          继续键存在但不可点
        </template>
        <template v-else-if="lab.probe.mode === 'errors'">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M4 6h16M4 12h16M4 18h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          当前为错误摘要视图
        </template>
        <template v-else>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2" />
          </svg>
          弹层未打开
        </template>
      </div>
      <dl class="probe-grid">
        <div><dt>舞台</dt><dd>{{ lab.probe.screenW }}×{{ lab.probe.screenH }}</dd></div>
        <div><dt>键盘占位</dt><dd>{{ lab.probe.keyboardH }}px</dd></div>
        <div>
          <dt>按钮距键盘顶</dt>
          <dd :class="{ 'probe-good': (lab.probe.gap ?? 0) >= 0 }">
            {{ lab.probe.gap === null ? '—' : `${lab.probe.gap}px` }}
          </dd>
        </div>
        <div>
          <dt>中心点命中</dt>
          <dd :class="lab.probe.ok ? 'probe-good' : ''">{{ lab.probe.mode === 'actions' ? lab.probe.hitTag : '—' }}</dd>
        </div>
        <div class="probe-grid__full">
          <dt>背景滚动锁定</dt>
          <dd>
            <span :class="lab.probe.backgroundLocked ? 'lock-yes' : 'lock-no'">
              {{ lab.probe.backgroundLocked ? '已锁定（位置保留）' : '未锁定' }}
            </span>
          </dd>
        </div>
      </dl>
    </section>

    <section class="console-card">
      <h2 class="console-title">保存场景脚本</h2>
      <button
        type="button"
        class="scenario-switch"
        role="switch"
        data-testid="arm-fail"
        :aria-checked="lab.nextSaveFails"
        @click="lab.nextSaveFails = !lab.nextSaveFails"
      >
        <span class="scenario-text">
          <strong>下一次保存失败</strong>
          <small>提交后注入一次 HTTP 500，开关自动复位，填写内容不丢</small>
        </span>
        <span class="switch-track" :class="{ 'is-on': lab.nextSaveFails }"><span class="switch-thumb" /></span>
      </button>
      <button
        type="button"
        class="scenario-switch"
        role="switch"
        data-testid="arm-late"
        :aria-checked="lab.nextSaveLate"
        @click="lab.nextSaveLate = !lab.nextSaveLate"
      >
        <span class="scenario-text">
          <strong>下一次迟到回执（6.5s）</strong>
          <small>提交后立刻关弹层、重开并修改；旧回执到达时必须被忽略</small>
        </span>
        <span class="switch-track" :class="{ 'is-on': lab.nextSaveLate }"><span class="switch-thumb" /></span>
      </button>
      <div class="receipt-head">
        <h3>回执记录</h3>
        <button type="button" class="link-btn" @click="clearReceipts">清空</button>
      </div>
      <ul class="receipt-log" aria-live="polite">
        <li v-if="lab.receipts.length === 0" class="receipt-empty">
          还没有保存请求。打开任一示例并提交后，这里会记录每次回执的去向。
        </li>
        <li
          v-for="entry in [...lab.receipts].reverse()"
          :key="entry.id"
          class="receipt-item"
          :data-receipt-status="entry.status"
        >
          <div class="receipt-item__top">
            <span class="receipt-badge" :class="STATUS_META[entry.status].cls">{{ STATUS_META[entry.status].label }}</span>
            <span class="receipt-scene">{{ entry.scene }}</span>
            <span class="receipt-time">{{ entry.at }}</span>
          </div>
          <div class="receipt-id">{{ entry.receiptId }}</div>
          <p class="receipt-msg">{{ entry.message }}</p>
        </li>
      </ul>
    </section>

    <section class="console-card">
      <h2 class="console-title">逐项复现路线</h2>
      <ol class="route-list">
        <li><b>打开短表单</b>：焦点落在姓名，背景不滚；开启“聚焦联动”时键盘自动弹起，看探针是否绿色。</li>
        <li><b>键盘与转屏</b>：手动切 260/360/半屏 460，再点“转屏”；继续键始终在键盘上方且可命中，焦点行自动露出。</li>
        <li><b>改错</b>：长表单直接点提交 → 底部切换为错误摘要 → 点“定位第一处错误”或某条错误，跳到字段继续改；全部改对后自动切回操作区。</li>
        <li><b>确认层与退出键</b>：点弹层右上角 ✕ 弹出确认层；按 Esc 只关确认层且焦点回到 ✕；再按 Esc 关弹层，焦点回到页面打开按钮。</li>
        <li><b>失败 + 迟到</b>：武装“保存失败”提交一次看失败横幅与重试；再武装“迟到回执”提交，立即关闭→重开→改几个字，等 6.5s 看到旧回执被忽略、内容不清空。</li>
        <li><b>重新开始</b>：点顶部“重新开始”，表单、场景开关、回执日志全部复位，可反复逐项复现。</li>
      </ol>
    </section>
  </aside>
</template>

<style scoped>
.console {
  flex: 0 0 336px;
  width: 336px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 8px;
}

.console-card {
  background: #ffffff;
  border: 1px solid #e3e8f2;
  border-radius: 16px;
  padding: 16px;
  box-shadow: 0 6px 20px rgba(16, 24, 40, 0.05);
}

.console-title {
  margin: 0 0 12px;
  font-size: 13.5px;
  font-weight: 800;
  color: #101828;
  display: flex;
  align-items: center;
  gap: 8px;
  letter-spacing: 0.02em;
}

.title-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #2f6bff;
  box-shadow: 0 0 0 4px rgba(47, 107, 255, 0.14);
}

.probe-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  font-size: 13.5px;
  font-weight: 700;
  margin-bottom: 12px;
}

.probe-status--ok {
  background: #ecfdf3;
  color: #067647;
  border: 1px solid #abefc6;
}

.probe-status--warn {
  background: #fffaeb;
  color: #b54708;
  border: 1px solid #fede8e;
}

.probe-status--idle {
  background: #f2f4f7;
  color: #475467;
  border: 1px solid #e4e7ec;
}

.probe-status--ok ~ * {}

.probe-grid {
  margin: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 12px;
}

.probe-grid > div {
  background: #f8fafc;
  border: 1px solid #eef1f6;
  border-radius: 10px;
  padding: 7px 10px;
}

.probe-grid__full {
  grid-column: 1 / -1;
}

.probe-grid dt {
  font-size: 10.5px;
  color: #98a2b3;
  font-weight: 600;
  margin-bottom: 2px;
}

.probe-grid dd {
  margin: 0;
  font-size: 12.5px;
  font-weight: 700;
  color: #344054;
  font-variant-numeric: tabular-nums;
  word-break: break-all;
}

.probe-good {
  color: #067647 !important;
}

.lock-yes {
  color: #067647;
}

.lock-no {
  color: #b54708;
}

.scenario-switch {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  border: 1px solid #e4e7ec;
  background: #fbfcfe;
  border-radius: 12px;
  padding: 11px 12px;
  margin-bottom: 9px;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.scenario-switch:hover {
  border-color: #b9c6e8;
  background: #f5f8ff;
}

.scenario-switch[aria-checked='true'] {
  border-color: #2f6bff;
  background: #eff4ff;
  box-shadow: 0 0 0 3px rgba(47, 107, 255, 0.12);
}

.scenario-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.scenario-text strong {
  font-size: 13px;
  color: #1d2939;
}

.scenario-text small {
  font-size: 11.5px;
  line-height: 1.5;
  color: #667085;
}

.switch-track {
  flex: none;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: #d0d5dd;
  position: relative;
  transition: background 0.18s ease;
}

.switch-track.is-on {
  background: #2f6bff;
}

.switch-thumb {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  transition: transform 0.18s cubic-bezier(0.32, 0.72, 0, 1);
}

.switch-track.is-on .switch-thumb {
  transform: translateX(16px);
}

.receipt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 14px 0 8px;
}

.receipt-head h3 {
  margin: 0;
  font-size: 12.5px;
  font-weight: 800;
  color: #344054;
}

.link-btn {
  border: none;
  background: none;
  color: #2f6bff;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  padding: 2px 4px;
}

.link-btn:hover {
  text-decoration: underline;
}

.receipt-log {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 240px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.receipt-empty {
  font-size: 12px;
  line-height: 1.6;
  color: #98a2b3;
  background: #f8fafc;
  border: 1px dashed #d0d5dd;
  border-radius: 10px;
  padding: 10px 12px;
}

.receipt-item {
  border: 1px solid #eef1f6;
  border-left-width: 3px;
  border-radius: 10px;
  padding: 8px 10px;
  background: #fcfdff;
}

.receipt-item[data-receipt-status='pending'] {
  border-left-color: #2f6bff;
}

.receipt-item[data-receipt-status='ok'] {
  border-left-color: #12b76a;
}

.receipt-item[data-receipt-status='failed'] {
  border-left-color: #f04438;
}

.receipt-item[data-receipt-status='stale'] {
  border-left-color: #f79009;
}

.receipt-item__top {
  display: flex;
  align-items: center;
  gap: 7px;
}

.receipt-badge {
  flex: none;
  font-size: 10.5px;
  font-weight: 800;
  padding: 2px 7px;
  border-radius: 999px;
}

.receipt-badge.is-pending {
  background: #eff4ff;
  color: #1d4ed8;
}

.receipt-badge.is-ok {
  background: #ecfdf3;
  color: #067647;
}

.receipt-badge.is-failed {
  background: #fef3f2;
  color: #d92d20;
}

.receipt-badge.is-stale {
  background: #fffaeb;
  color: #b54708;
}

.receipt-scene {
  font-size: 11.5px;
  font-weight: 700;
  color: #344054;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.receipt-time {
  margin-left: auto;
  flex: none;
  font-size: 10.5px;
  color: #98a2b3;
  font-variant-numeric: tabular-nums;
}

.receipt-id {
  margin-top: 4px;
  font-size: 10.5px;
  color: #98a2b3;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.receipt-msg {
  margin: 3px 0 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: #667085;
}

.route-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.route-list li {
  font-size: 12.5px;
  line-height: 1.65;
  color: #475467;
}

.route-list b {
  color: #1d2939;
}

@media (max-width: 1080px) {
  .console {
    flex-basis: auto;
    width: 100%;
  }
}
</style>
