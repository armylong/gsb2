<script setup lang="ts">
import { computed } from 'vue'
import { store, batchApplicableCount } from '../stores/arrange'
import { proposalApplicable } from '../domain/planner'
import { groupColor } from '../domain/colors'
import { rangeText, specWidth } from '../domain/placement'
import AppIcon from './AppIcon.vue'
import type { BatchProposal } from '../types'

const session = computed(() => store.state.batch)

const fitCount = computed(() =>
  session.value ? session.value.selectedIds.filter((id) => session.value!.proposals[id]?.fit).length : 0,
)
const failCount = computed(() =>
  session.value
    ? session.value.selectedIds.filter((id) => {
        const p = session.value!.proposals[id]
        return p && !p.fit && !p.locked
      }).length
    : 0,
)
const lockedCount = computed(() =>
  session.value ? session.value.selectedIds.filter((id) => session.value!.proposals[id]?.locked).length : 0,
)

function groupOf(id: string) {
  return store.state.show.groups.find((g) => g.id === id)
}
function zoneName(id: string): string {
  return store.state.zones.find((z) => z.id === id)?.name ?? id
}
function originalRange(p: BatchProposal): string {
  const g = groupOf(p.groupId)
  if (!g) return '—'
  return rangeText(g.start, specWidth(store.state.specs, g.specId))
}
function onStartInput(p: BatchProposal, e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  store.setProposalStart(p.groupId, v)
}
function manualProblemLines(p: BatchProposal): string[] {
  const r = p.manualIssues
  if (!r || r.valid) return []
  const lines: string[] = []
  for (const v of r.rangeViolations) {
    lines.push(`${v.direction === 'above' ? '越过上限' : '低于下限'}：${v.numbers.join('、')} 号不在 ${v.zoneName}（${v.zoneMin}–${v.zoneMax}）内`)
  }
  for (const c of r.collisions) {
    lines.push(`${c.number} 号与「${c.groupName}」撞号`)
  }
  if (!r.inputValid) lines.push('起始号码必须是大于 0 的整数')
  return lines
}
</script>

<template>
  <template v-if="store.state.batchDrawerOpen && session">
    <div class="drawer-scrim" @click="store.closeBatch()" />
    <aside class="batch-drawer" role="dialog" aria-label="批量试排结果">
      <div class="drawer-head">
        <div>
          <h2><AppIcon name="layers" :size="17" style="color: var(--amber)" /> 批量位置试排</h2>
          <p>算法只生成提案：排不下的保留原位并附原因；勾选后才会写入演出版。</p>
        </div>
        <button class="btn btn-ghost btn-icon drawer-close" aria-label="关闭" @click="store.closeBatch()">
          <AppIcon name="close" :size="17" />
        </button>
      </div>

      <div class="drawer-body">
        <!-- 选项 -->
        <div class="card card-pad" style="box-shadow:none">
          <div class="option-grid">
            <div class="field">
              <label>目标分区</label>
              <select
                :value="session.targetZoneId ?? ''"
                @change="store.setBatchOptions({ targetZoneId: ($event.target as HTMLSelectElement).value === '' ? null : ($event.target as HTMLSelectElement).value })"
              >
                <option value="">保持各灯组原分区</option>
                <option v-for="z in store.state.zones" :key="z.id" :value="z.id">
                  统一试到「{{ z.name }}」（{{ z.min }}–{{ z.max }}）
                </option>
              </select>
            </div>
            <div class="field">
              <label>排布顺序</label>
              <select
                :value="session.order"
                @change="store.setBatchOptions({ order: ($event.target as HTMLSelectElement).value as 'width-desc' | 'start-asc' })"
              >
                <option value="width-desc">宽度优先（宽组先占位）</option>
                <option value="start-asc">按原起始号顺序</option>
              </select>
            </div>
          </div>
          <div style="margin-top: 10px">
            <button class="btn btn-sm" @click="store.runBatch()">
              <AppIcon name="reset" :size="13" /> 按当前选项重新试排
            </button>
          </div>
        </div>

        <!-- 汇总 -->
        <div class="batch-summary">
          <span class="sum-pill fit"><AppIcon name="check" :size="13" /> 排得下 <span class="n">{{ fitCount }}</span></span>
          <span class="sum-pill fail"><AppIcon name="warn" :size="13" /> 排不下 <span class="n">{{ failCount }}</span></span>
          <span class="sum-pill locked"><AppIcon name="lock" :size="13" /> 已锁定 <span class="n">{{ lockedCount }}</span></span>
        </div>

        <!-- 每条提案 -->
        <div
          v-for="id in session.selectedIds"
          :key="id"
          class="prop-card"
          :class="{ 'is-fit': session.proposals[id].fit && !session.proposals[id].locked, 'is-fail': !session.proposals[id].fit && !session.proposals[id].locked, 'is-locked': session.proposals[id].locked }"
        >
          <div class="prop-top">
            <span class="group-dot" :style="{ background: groupColor(id) }" />
            <div style="min-width:0">
              <div class="prop-name">{{ groupOf(id)?.name ?? id }}</div>
              <div class="prop-id">{{ id }} · 宽 {{ session.proposals[id].width }} 号</div>
            </div>
            <span
              class="status-badge"
              :class="session.proposals[id].locked ? 'locked' : session.proposals[id].fit ? 'fit' : 'fail'"
            >
              <AppIcon v-if="session.proposals[id].locked" name="lock" :size="12" />
              <AppIcon v-else-if="session.proposals[id].fit" name="check" :size="12" />
              <AppIcon v-else name="warn" :size="12" />
              {{ session.proposals[id].locked ? '已锁定' : session.proposals[id].fit ? '排得下' : '排不下' }}
            </span>
          </div>

          <div class="prop-route">
            <span class="route-box">{{ zoneName(groupOf(id)?.zoneId ?? '') }} {{ originalRange(session.proposals[id]) }}</span>
            <AppIcon name="arrowRight" :size="14" class="route-arrow" />
            <span class="route-box" :style="session.proposals[id].fit ? { color: 'var(--green)', borderColor: 'rgba(52,211,153,.4)' } : {}">
              {{ zoneName(session.proposals[id].zoneId) }}
              {{ session.proposals[id].fit ? rangeText(session.proposals[id].start, session.proposals[id].width) : '未找到位置' }}
            </span>
          </div>

          <!-- 可排下：允许手动微调起始号，实时复核 -->
          <div v-if="!session.proposals[id].locked" class="prop-edit">
            <label>试排起始号</label>
            <input
              type="number"
              min="1"
              :value="session.proposals[id].start"
              :class="{ 'is-invalid': !!session.proposals[id].manualIssues && !session.proposals[id].manualIssues!.valid }"
              @input="onStartInput(session.proposals[id], $event)"
            />
            <span v-if="session.proposals[id].manualIssues && session.proposals[id].manualIssues!.valid" style="font-size:11.5px; color: var(--green)">
              <AppIcon name="check" :size="12" /> 手动调整后仍无冲突
            </span>
          </div>

          <!-- 失败原因 -->
          <div v-if="session.proposals[id].reason" class="prop-reason">
            <AppIcon name="warn" :size="14" />
            <span>{{ session.proposals[id].reason }}</span>
          </div>

          <!-- 手动调整产生的问题 -->
          <div v-if="manualProblemLines(session.proposals[id]).length" class="prop-mini-issues">
            <div v-for="line in manualProblemLines(session.proposals[id])" :key="line">· {{ line }}</div>
          </div>

          <!-- 应用勾选 -->
          <label
            v-if="!session.proposals[id].locked"
            class="prop-apply"
            :class="{ 'is-disabled': !proposalApplicable(session.proposals[id]) }"
          >
            <input
              type="checkbox"
              :checked="session.proposals[id].apply"
              :disabled="!proposalApplicable(session.proposals[id])"
              @change="store.toggleProposalApply(id)"
            />
            {{ session.proposals[id].fit ? '应用此改动（可在此取消勾选）' : '排不下，保留原位' }}
          </label>
          <div v-else class="prop-apply is-disabled" style="cursor: default">
            <AppIcon name="lock" :size="13" /> 锁定组保持原位，不参与本次应用
          </div>
        </div>
      </div>

      <div class="drawer-foot">
        <span class="df-info">当前勾选可应用 <b style="color: var(--green)">{{ batchApplicableCount }}</b> 项；未勾选 / 排不下的灯组保留原位</span>
        <span class="spacer" />
        <button class="btn" @click="store.closeBatch()">放弃试排</button>
        <button class="btn btn-primary" :disabled="batchApplicableCount === 0" @click="store.commitBatch()">
          <AppIcon name="check" :size="15" /> 应用选中改动
        </button>
      </div>
    </aside>
  </template>
</template>
