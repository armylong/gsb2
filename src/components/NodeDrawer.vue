<script setup lang="ts">
import { computed, ref } from 'vue'
import { store, type DrawerTarget } from '../store/review'
import { analyzeReceiptOrder, fmtTime, previewChoice } from '../engine/timing'
import type { ChoicePreview, SignalView } from '../types'
import { laneColor } from '../utils/lane'
import Icon from './Icon.vue'

const props = defineProps<{ target: DrawerTarget }>()

const session = store.sessions[props.target.raceId]
const race = session.race

const res = computed(() => store.resolution(session, props.target.lane))
const slot = computed(
  () => res.value.slots.find((s) => s.checkpoint.id === props.target.cpId) ?? res.value.slots[0],
)

const allLaneViews = computed<SignalView[]>(() =>
  store.views(session).filter((v) => v.lane === props.target.lane),
)
const candidates = computed(() =>
  allLaneViews.value
    .filter((v) => !session.data.excluded[v.id])
    .sort((a, b) => a.t - b.t || a.seq - b.seq || a.id.localeCompare(b.id)),
)
const excludedViews = computed(() => allLaneViews.value.filter((v) => session.data.excluded[v.id]))
const receiptMap = computed(() => analyzeReceiptOrder(session.raw))

const selectedId = ref<string>(slot.value?.adoptedId ?? candidates.value[0]?.id ?? '')

const preview = computed<ChoicePreview | null>(() => {
  if (!selectedId.value) return null
  return previewChoice(race, props.target.lane, store.views(session), session.data, props.target.cpId, selectedId.value)
})

function clusterOf(v: SignalView) {
  return res.value.clusters.find((c) => c.signals.some((s) => s.id === v.id)) ?? null
}
function isLate(v: SignalView) {
  return v.origin === 'raw' && Boolean(v.raw && receiptMap.value.get(v.id)?.late)
}
function isCurrentAdopted(v: SignalView) {
  return slot.value?.adoptedId === v.id
}

function confirmAdopt() {
  if (!selectedId.value) return
  const ok = store.chooseCandidate(props.target.raceId, props.target.lane, props.target.cpId, selectedId.value)
  if (ok) store.closeDrawer()
}

function excludeSelected() {
  if (!selectedId.value) return
  store.toggleExcluded(props.target.raceId, selectedId.value)
  store.closeDrawer()
}
function goAdd() {
  store.openAdd(props.target.raceId, props.target.lane, props.target.cpId)
  store.closeDrawer()
}
function goReassign() {
  if (!selectedId.value) return
  store.openReassign(props.target.raceId, selectedId.value)
  store.closeDrawer()
}
</script>

<template>
  <div class="overlay-backdrop" @click.self="store.closeDrawer()">
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="节点复核">
      <header class="overlay-head">
        <div
          style="width: 42px; height: 42px; border-radius: 11px; flex: none; display: grid; place-items: center; color: #fff; font-weight: 800; background: linear-gradient(150deg, var(--c), var(--c2));"
          :style="{ '--c': laneColor(target.lane), '--c2': laneColor(target.lane) + 'bb' }"
        >
          {{ slot?.checkpoint.short ?? '节点' }}
        </div>
        <div>
          <h3>
            {{ race.name }} · 第 {{ target.lane }} 泳道 · {{ slot?.checkpoint.label ?? target.cpId }}
            <span class="status-pill" :class="slot?.status === 'ok' ? 'confirmed' : slot?.status === 'missing' ? 'pending' : 'stale'" style="margin-left: 6px">
              {{ slot?.status === 'ok' ? '对位正常' : slot?.status === 'duplicate' ? '疑似重复' : slot?.status === 'missing' ? '缺失' : '需处理' }}
            </span>
          </h3>
          <div class="oh-sub">选择一条信号作为本趟采用；下方实时预览对后续趟次对位的影响，确认后写入复核记录。</div>
        </div>
        <button class="btn icon-btn overlay-close" aria-label="关闭" @click="store.closeDrawer()">
          <Icon name="close" :size="18" />
        </button>
      </header>

      <div class="overlay-body">
        <!-- 当前采用 -->
        <section class="panel-card">
          <h4><Icon name="check-circle" :size="15" /> 当前采用</h4>
          <div class="current-adopt">
            <span class="ca-time num">{{ slot?.signal ? fmtTime(slot.signal.t) : '—:——.———' }}</span>
            <span class="mono small" style="font-weight: 700">{{ slot?.adoptedId ?? '无（节点缺失）' }}</span>
            <span v-if="slot?.splitSec !== null && slot?.splitSec !== undefined" class="tag tag-cand">
              分段 {{ slot.splitSec.toFixed(3) }}s
            </span>
            <span v-if="slot?.signal?.origin === 'manual'" class="tag tag-manual">
              补登 · {{ slot.signal.supplement?.source }}
            </span>
          </div>
          <div v-for="(iss, i) in slot?.issues ?? []" :key="i" class="form-warn" style="margin-top: 8px">
            <Icon :name="iss.level === 'error' ? 'alert' : 'info'" :size="14" />
            <span>{{ iss.message }}</span>
          </div>
        </section>

        <!-- 级联预览 -->
        <section class="panel-card" v-if="preview">
          <h4><Icon name="swap" :size="15" /> 采用「{{ selectedId }}」后的下游影响</h4>
          <div class="cascade-banner" :class="preview.downstreamChanged ? 'on' : 'off'">
            <Icon :name="preview.downstreamChanged ? 'alert' : 'check-circle'" :size="16" />
            <span v-if="preview.downstreamChanged">
              后续趟次的对位<b>会发生变化</b>（见紫色行），请确认这是期望的顺延结果。
            </span>
            <span v-else-if="preview.changes.some((c) => c.changed)">
              仅本趟采用信号/时间变化，<b>后面的趟次对位不变</b>。
            </span>
            <span v-else>该信号与当前采用一致，对位与后续趟次均不变。</span>
          </div>
          <div class="diff-list" style="margin-top: 10px">
            <div
              v-for="c in preview.changes"
              :key="c.checkpointId"
              class="diff-row"
              :class="{ changed: c.changed, cascade: c.changed && c.order > (slot?.checkpoint.order ?? 0) }"
            >
              <span class="diff-node">{{ c.label }}</span>
              <span class="diff-detail">{{ c.detail }}</span>
              <span class="diff-arrow num">
                {{ c.beforeId ?? '缺失' }} → {{ c.afterId ?? '缺失' }}
                <br />
                <span style="font-weight: 500; opacity: .8">
                  {{ c.beforeT !== null ? fmtTime(c.beforeT) : '—' }} → {{ c.afterT !== null ? fmtTime(c.afterT) : '—' }}
                </span>
              </span>
            </div>
          </div>
        </section>

        <!-- 候选列表 -->
        <section class="panel-card">
          <h4><Icon name="signal" :size="15" /> 本泳道候选信号（按比赛时间）</h4>
          <div class="cand-list">
            <button
              v-for="v in candidates"
              :key="v.id"
              class="cand-row"
              :class="{ selected: selectedId === v.id, 'is-adopted': isCurrentAdopted(v) }"
              @click="selectedId = v.id"
            >
              <span class="cand-radio" />
              <span class="cand-main">
                <span class="cand-line1">
                  <span class="cand-id">{{ v.id }}</span>
                  <span class="cand-time">{{ fmtTime(v.t) }}</span>
                  <span v-if="isCurrentAdopted(v)" class="tag tag-used">当前采用</span>
                  <span v-if="clusterOf(v)?.duplicate" class="tag tag-dup">疑似重复簇 ×{{ clusterOf(v)?.signals.length }}</span>
                  <span v-if="isLate(v)" class="tag tag-late">迟到</span>
                  <span v-if="v.origin === 'manual'" class="tag tag-manual">补登·{{ v.supplement?.source }}</span>
                </span>
                <span class="cand-meta">
                  <template v-if="v.raw">接收 #{{ v.raw.seq }} · {{ v.raw.device }} · {{ v.raw.wall }}</template>
                  <template v-else>补登记录 · {{ v.supplement?.reason }}</template>
                </span>
              </span>
            </button>
            <p v-if="!candidates.length" class="muted small" style="margin: 4px 0">
              本泳道没有可用信号，请使用「补登」或从原始信号流「改派」一条过来。
            </p>
          </div>

          <div v-if="excludedViews.length" style="margin-top: 12px">
            <h4 style="color: var(--ink-3)"><Icon name="ban" :size="14" /> 已弃用（{{ excludedViews.length }}）</h4>
            <div class="cand-list">
              <div v-for="v in excludedViews" :key="v.id" class="cand-row" style="opacity: .7">
                <span class="cand-main">
                  <span class="cand-line1"><span class="cand-id">{{ v.id }}</span><span class="cand-time">{{ fmtTime(v.t) }}</span></span>
                  <span class="cand-meta">弃用原因：{{ session.data.excluded[v.id]?.reason }}</span>
                </span>
                <button class="btn btn-xs" @click="store.toggleExcluded(target.raceId, v.id)">恢复</button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <footer class="overlay-foot">
        <button class="btn" @click="goAdd"><Icon name="plus" :size="15" /> 补登一次</button>
        <button class="btn" :disabled="!selectedId" @click="goReassign"><Icon name="swap" :size="15" /> 改派到其他泳道</button>
        <button class="btn btn-danger" :disabled="!selectedId" @click="excludeSelected">
          <Icon name="ban" :size="15" /> 弃用所选
        </button>
        <span style="flex: 1"></span>
        <button class="btn" @click="store.closeDrawer()">取消</button>
        <button class="btn btn-primary" :disabled="!selectedId" @click="confirmAdopt">
          <Icon name="check" :size="15" /> 确认采用
        </button>
      </footer>
    </aside>
  </div>
</template>
