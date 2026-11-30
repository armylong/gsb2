<script setup lang="ts">
import { computed } from 'vue'
import type { HandoverRecord, MergeIssue, MergeValidation } from '../domain/types'
import { acknowledgmentKey, acknowledgmentKeys, acknowledgmentLabel } from '../state/desk'

const props = defineProps<{
  validation: MergeValidation
  acknowledged: string[]
  incomingRecords: HandoverRecord[]
  canCommit: boolean
  commitMessage: string | null
}>()

const emit = defineEmits<{
  (event: 'acknowledge', key: string): void
  (event: 'unacknowledge', key: string): void
  (event: 'acknowledge-all'): void
  (event: 'commit'): void
  (event: 'clear'): void
}>()

const allAcknowledged = computed(() =>
  acknowledgmentKeys(props.validation).every((key) => props.acknowledged.includes(key)),
)

const status = computed<'empty' | 'blocked' | 'needs-ack' | 'ready'>(() => {
  if (!props.validation.outgoing || props.validation.incoming.length === 0) return 'empty'
  if (!props.validation.canMerge) return 'blocked'
  return allAcknowledged.value ? 'ready' : 'needs-ack'
})

const statusLabel = computed(
  () =>
    ({
      empty: '待选择',
      blocked: '不可合并',
      'needs-ack': '待人工确认',
      ready: '可确认',
    })[status.value],
)

function issueKey(issue: MergeIssue, subjectId: string): string {
  return acknowledgmentKey(issue, subjectId)
}

function issueLabel(issue: MergeIssue, subjectId: string): string {
  return acknowledgmentLabel(issue, subjectId, props.incomingRecords)
}

function toggleIssue(issue: MergeIssue, subjectId: string): void {
  const key = acknowledgmentKey(issue, subjectId)
  if (props.acknowledged.includes(key)) emit('unacknowledge', key)
  else emit('acknowledge', key)
}

const quantity = computed(() => props.validation.quantities)
</script>

<template>
  <aside class="merge-panel" aria-label="合并确认">
    <header class="panel-head">
      <h2>合并确认</h2>
      <span class="status-pill" :class="status" data-test="merge-status">{{ statusLabel }}</span>
    </header>

    <div class="qty-box" data-test="quantity-summary">
      <div class="qty-line">
        <span>交出</span>
        <strong>{{ quantity.outgoingQty }} {{ quantity.unit }}</strong>
        <span class="arrow" aria-hidden="true">→</span>
        <span>接收合计</span>
        <strong>{{ quantity.incomingQty }} {{ quantity.unit }}</strong>
      </div>
      <div class="qty-calc" aria-live="polite">
        <span v-if="validation.incoming.length > 0" class="calc">
          {{ validation.incoming.map((r) => r.qty).join(' + ') }} = {{ quantity.incomingQty }}
        </span>
        <span v-else class="calc muted">选择接收记录后显示计算结果</span>
        <span
          v-if="validation.incoming.length > 0"
          class="coverage"
          :class="quantity.coverage"
          data-test="coverage"
        >
          <template v-if="quantity.coverage === 'exact'">与交出数量一致</template>
          <template v-else-if="quantity.coverage === 'short'">
            尚缺 {{ quantity.uncoveredQty }} {{ quantity.unit }}
          </template>
          <template v-else>超出 {{ quantity.overQty }} {{ quantity.unit }}</template>
        </span>
      </div>
      <p v-if="validation.incoming.length > 0 && !quantity.sameUnit" class="hint-line bad">
        单位不一致，请先统一单位再合并
      </p>
    </div>

    <section v-if="validation.blockers.length" class="issue-group blockers" aria-label="阻断项">
      <h3>无法合并</h3>
      <p v-for="(issue, index) in validation.blockers" :key="'b' + index" class="issue block">
        <span class="issue-mark" aria-hidden="true">✕</span>{{ issue.message }}
      </p>
    </section>

    <section v-if="validation.confirmNeeded.length" class="issue-group confirms" aria-label="需人工确认项">
      <h3>请逐项核对</h3>
      <template v-for="(issue, issueIndex) in validation.confirmNeeded" :key="'c' + issueIndex">
        <p class="issue confirm-msg">{{ issue.message }}</p>
        <label
          v-for="subjectId in issue.subjectIds"
          :key="issueKey(issue, subjectId)"
          class="ack-item"
          :data-ack-key="issueKey(issue, subjectId)"
        >
          <input
            type="checkbox"
            :checked="acknowledged.includes(issueKey(issue, subjectId))"
            :data-test="'ack-' + issue.code + '-' + subjectId"
            @change="toggleIssue(issue, subjectId)"
          />
          <span>{{ issueLabel(issue, subjectId) }}</span>
        </label>
      </template>
      <button
        v-if="!allAcknowledged"
        type="button"
        class="link-button"
        data-test="ack-all"
        @click="emit('acknowledge-all')"
      >我已知悉以上各项，一并勾选</button>
    </section>

    <p v-if="commitMessage" class="commit-message" role="status">{{ commitMessage }}</p>

    <footer class="panel-actions">
      <button
        type="button"
        class="ghost"
        data-test="clear-selection"
        :disabled="!validation.outgoing && validation.incoming.length === 0"
        @click="emit('clear')"
      >清空选择</button>
      <button
        type="button"
        class="primary"
        data-test="commit"
        :disabled="!canCommit"
        @click="emit('commit')"
      >确认合并</button>
    </footer>
    <p class="panel-hint">未覆盖的差额会随合并结果留待处理，可从结果区继续核对。</p>
  </aside>
</template>
