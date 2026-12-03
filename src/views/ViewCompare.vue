<script setup lang="ts">
import { computed, ref } from 'vue'
import { board } from '../state/board'
import type { ShowTransition } from '../engine/types'
import { diffLooks } from '../engine/planner'
import TransitionTimeline from '../components/TransitionTimeline.vue'
import LookCard from '../components/LookCard.vue'
import ItemPill from '../components/ItemPill.vue'

const transitionKey = ref(board.state.compare.transitionKey)
const openReasons = ref<Record<string, boolean>>({})

const transition = computed<ShowTransition>(() => {
  const found = board.transitions.find((t) => t.key === transitionKey.value)
  return found ?? board.transitions[0]
})

const subsA = computed(() => board.state.subs)
/** B 从 A 的替用品出发，再叠加临时试算的改动；这样差别只来自 B 的选择。 */
const subsB = computed(() => ({ ...board.state.subs, ...board.state.compare.subsB }))

const planA = computed(() => board.planWithSubs(transition.value,
  subsForPlan(subsA.value)))
const planB = computed(() => board.planWithSubs(transition.value,
  subsForPlan(subsB.value)))

function subsForPlan(subs: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(subs).filter(([originalId]) => {
      const seg = board.show.segments[transition.value.fromSeg]
      const segTo = board.show.segments[transition.value.toSeg]
      const involves = (s: { items: string[] }) => s.items.includes(originalId)
      return involves(seg[transition.value.fromPhase]) || involves(segTo[transition.value.toPhase])
    }),
  )
}

const swapOptions = computed(() => {
  const involved = new Set<string>()
  for (const it of [...planA.value.from.items, ...planA.value.to.items]) {
    if (it.viaSub) involved.add(it.viaSub.replaces)
    else if (board.show.substitutes.some((s) => s.replaces === it.id)) involved.add(it.id)
  }
  return board.show.substitutes.filter((s) => involved.has(s.replaces))
})

const rows = computed(() => {
  const extra: Record<string, string[]> = {}
  const originalName = (id: string) => board.findItem(board.show, id)?.name ?? id
  for (const sub of board.show.substitutes) {
    const inB = board.state.compare.subsB[sub.replaces] === sub.id
    const inA = board.state.subs[sub.replaces] === sub.id
    if (!inB && inA) {
      extra[sub.id] = [`B 方案撤回了替用品「${sub.name}」`]
      extra[sub.replaces] = [`B 方案恢复用「${originalName(sub.replaces)}」`]
    }
    if (inB && !inA) {
      extra[sub.id] = [`B 方案临时用「${sub.name}」替代「${originalName(sub.replaces)}」`]
      extra[sub.replaces] = [`B 方案把它换成了「${sub.name}」`]
      for (const invId of sub.invalidates ?? []) {
        extra[invId] = [`因替用品「${sub.name}」，B 方案里不再适用`]
      }
    }
  }
  return diffLooks(planA.value.to, planB.value.to, extra)
})

const changedRows = computed(() => rows.value.filter((r) => r.changed))

function toggleReason(id: string): void {
  openReasons.value[id] = !openReasons.value[id]
}

function applySubToB(subId: string): void {
  const sub = board.findSub(subId)
  if (!sub) return
  const current = board.state.compare.subsB[sub.replaces]
  if (current === sub.id) delete board.state.compare.subsB[sub.replaces]
  else board.state.compare.subsB[sub.replaces] = sub.id
}

function resetB(): void {
  board.state.compare.subsB = {}
}

/** 只列 B 相对 A 的改动。 */
const bSubsList = computed(() =>
  Object.entries(board.state.compare.subsB).map(([originalId, subId]) => ({
    original: board.findItem(board.show, originalId),
    sub: board.findSub(subId),
    originalId,
    subId,
  })),
)

const activeSubsOfA = computed(() =>
  Object.entries(subsA.value)
    .filter(([originalId]) => swapOptions.value.some((s) => s.replaces === originalId))
    .map(([originalId, subId]) => ({
      original: board.findItem(board.show, originalId),
      sub: board.findSub(subId),
    })),
)

const bothFeasible = computed(() => planA.value.feasible === planB.value.feasible)
const actionGap = computed(() => planB.value.actions - planA.value.actions)
</script>

<template>
  <div class="comparewrap">
    <section class="card">
      <div class="card__head">
        <div>
          <span class="eyebrow">并排试算</span>
          <h3 class="card__title">同一段换装的两套方案</h3>
          <p class="card__sub">A 用本段已选的替用品；B 是临时试用，不写回方案。差别可以展开看原因。</p>
        </div>
        <label class="field">
          <span class="eyebrow">换装段</span>
          <select v-model="transitionKey" class="select">
            <option v-for="t in board.transitions" :key="t.key" :value="t.key">{{ t.label }}</option>
          </select>
        </label>
      </div>
      <div class="card__body">
        <div class="comparehead">
          <div class="comparecol comparecol--a">
            <span class="chip chip--teal">方案 A · 本段已选</span>
            <span class="chip chip--muted">{{ planA.actions }} 步 · {{ planA.feasible ? '可行' : '不可行' }}</span>
          </div>
          <div class="comparecol comparecol--b">
            <span class="chip chip--gold">方案 B · 临时试算</span>
            <span class="chip chip--muted">{{ planB.actions }} 步 · {{ planB.feasible ? '可行' : '不可行' }}</span>
            <span
              v-if="!bothFeasible || actionGap !== 0"
              class="chip"
              :class="actionGap < 0 ? 'chip--teal' : 'chip--gold'"
            >
              比 A {{ actionGap > 0 ? '多' : '少' }} {{ Math.abs(actionGap) }} 步
            </span>
          </div>
        </div>

        <div class="comparebody">
          <div class="comparepane">
            <TransitionTimeline :transition="transition" :plan="planA" />
          </div>
          <div class="comparepane">
            <TransitionTimeline :transition="transition" :plan="planB" />
          </div>
        </div>

        <div class="looks">
          <LookCard :look="planA.to" title="A 目标套" compact />
          <LookCard :look="planB.to" title="B 目标套" compact />
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card__head">
        <div>
          <span class="eyebrow">差别与原因</span>
          <h3 class="card__title">点开每一条看为什么不同</h3>
        </div>
        <span class="chip chip--muted">{{ changedRows.length }} 处不同</span>
      </div>
      <div class="card__body">
        <div v-if="!changedRows.length" class="muted difflist__empty">
          两边实际穿着一致，动作数也一样。换一件替用品试试。
        </div>
        <ul class="difflist">
          <li v-for="row in changedRows" :key="row.id" class="diffline">
            <button type="button" class="diffline__head" @click="toggleReason(row.id)">
              <span class="diffline__caret">{{ openReasons[row.id] ? '▾' : '▸' }}</span>
              <span class="diffline__label">{{ row.label }}</span>
              <span class="diffline__sides">
                <span class="diffline__side">{{ row.left }}</span>
                <span class="diffline__sep">→</span>
                <span class="diffline__side">{{ row.right }}</span>
              </span>
            </button>
            <ul v-if="openReasons[row.id]" class="diffline__reasons">
              <li v-for="(r, i) in row.reasons" :key="i">{{ r }}</li>
            </ul>
          </li>
        </ul>
      </div>
    </section>

    <section class="card">
      <div class="card__head">
        <div>
          <span class="eyebrow">B 方案替用品</span>
          <h3 class="card__title">临时挑一件替用品试算</h3>
          <p class="card__sub">点一下加到 B 方案；再点一次撤回。A 方案不受影响。</p>
        </div>
        <button class="btn btn--ghost btn--small" type="button" @click="resetB">清空 B 替用品</button>
      </div>
      <div class="card__body">
        <div v-if="!swapOptions.length" class="muted">这一段没有可替换的件。</div>
        <div class="subgrid">
          <button
            v-for="sub in swapOptions"
            :key="sub.id"
            type="button"
            class="subcard"
            :class="{
              'subcard--on': subsB[sub.replaces] === sub.id,
              'subcard--shadow': subsA[sub.replaces] === sub.id,
            }"
            @click="applySubToB(sub.id)"
          >
            <span class="subcard__row">
              <span class="swatch" :style="{ background: sub.color }" aria-hidden="true" />
              <span class="subcard__name">{{ sub.name }}</span>
              <span v-if="subsB[sub.replaces] === sub.id" class="chip chip--teal">B 已选</span>
              <span v-else-if="subsA[sub.replaces] === sub.id" class="chip chip--muted">A 在用</span>
            </span>
            <span class="subcard__orig">替代「{{ board.findItem(board.show, sub.replaces)?.name }}」</span>
            <span class="subcard__delta" :class="{ 'subcard__delta--neg': sub.actionDelta < 0 }">
              动作 {{ sub.actionDelta > 0 ? '+' : '' }}{{ sub.actionDelta }} 步
            </span>
            <span v-if="sub.invalidates?.length" class="subcard__invalid">
              让 {{ sub.invalidates.map((id) => board.findItem(board.show, id)?.name).join('、') }} 不再适用
            </span>
          </button>
        </div>
        <ul v-if="bSubsList.length" class="bSubs">
          <li v-for="row in bSubsList" :key="row.subId">
            <ItemPill v-if="row.original" :item="row.original" show-slot />
            <span class="muted">被替换为</span>
            <ItemPill v-if="row.sub" :item="row.sub" show-slot />
          </li>
        </ul>
        <p v-if="activeSubsOfA.length" class="aSubs muted">
          A 方案当前在用：{{ activeSubsOfA.map((x) => x.sub?.name).join('、') }}
        </p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.comparewrap {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.select {
  font: inherit;
  font-size: 12.5px;
  padding: 6px 9px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--paper);
  color: var(--ink);
  min-width: 220px;
}

.comparehead {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  margin-bottom: 8px;
}

.comparecol {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
}

.comparecol--a {
  background: linear-gradient(90deg, rgba(220, 234, 231, 0.8), transparent);
}

.comparecol--b {
  background: linear-gradient(90deg, rgba(242, 232, 207, 0.8), transparent);
}

.comparebody {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  align-items: start;
}

.comparepane {
  border-left: 1px solid var(--line);
  padding-left: 12px;
}

.looks {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  margin-top: 14px;
}

.difflist {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.diffline {
  border: 1px solid var(--line-soft);
  border-radius: 8px;
  overflow: hidden;
}

.diffline__head {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  text-align: left;
  border: 0;
  background: var(--paper);
  padding: 9px 11px;
  font-size: 12.5px;
}

.diffline__head:hover {
  background: var(--paper-deep);
}

.diffline__caret {
  color: var(--ink-faint);
  width: 10px;
}

.diffline__label {
  font-weight: 600;
  min-width: 68px;
}

.diffline__sides {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--ink-soft);
}

.diffline__side {
  font-size: 12px;
}

.diffline__sep {
  color: var(--ink-faint);
}

.diffline__reasons {
  padding: 8px 14px 10px 33px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  background: var(--card);
  border-top: 1px dashed var(--line-soft);
}

.diffline__reasons li {
  font-size: 12px;
  color: var(--ink-soft);
  line-height: 1.6;
}

.difflist__empty {
  font-size: 12.5px;
  padding: 8px 0;
}

.subgrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}

.subcard {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  background: var(--card);
  padding: 10px 12px;
  text-align: left;
}

.subcard:hover {
  border-color: var(--ink-soft);
}

.subcard--on {
  border-color: var(--teal);
  background: linear-gradient(180deg, #f8fcfb, #eff7f5);
}

.subcard--shadow {
  box-shadow: inset 0 0 0 1px rgba(163, 58, 48, 0.25);
}

.subcard__row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.subcard__name {
  font-weight: 600;
  font-size: 13px;
}

.subcard__orig {
  font-size: 11.5px;
  color: var(--ink-faint);
}

.subcard__delta {
  font-size: 11.5px;
  color: #7c611f;
}

.subcard__delta--neg {
  color: var(--teal);
}

.subcard__invalid {
  font-size: 11px;
  color: var(--danger);
}

.bSubs {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 12px;
}

.bSubs li {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}

.aSubs {
  font-size: 11.5px;
  margin-top: 12px;
}

@media (max-width: 980px) {
  .comparebody,
  .comparehead,
  .looks {
    grid-template-columns: 1fr;
  }
}
</style>
