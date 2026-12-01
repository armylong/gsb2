<script setup lang="ts">
import { computed } from 'vue'
import type { Blocker, LegResult, RouteStep } from '../lib/types'
import {
  activeConditionTab,
  activePlan,
  compareMode,
  effectiveConditions,
  clearTrial,
  closures,
  describeConditions,
  displayLegs,
  displayPlan,
  freezeAfterLeg,
  freezeAtBlocked,
  frozenLegs,
  frozenPrefix,
  graph,
  nodeName,
  resumeFromFrozen,
  runTrial,
  stepNodeNames,
  stops,
  trial,
  trialActive,
} from '../state'
import { closureTags, groupSteps, metres } from '../lib/display'

const nameOf = computed(() => nodeName.value)

const totalDistance = computed(() => displayLegs.value.reduce((sum, l) => sum + l.distanceM, 0))
const totalSteps = computed(() => displayLegs.value.reduce((sum, l) => sum + l.stepsM, 0))
const reachedStopCount = computed(() => displayLegs.value.filter((l) => l.found).length)
const stopCount = computed(() => frozenPrefix.value?.originalStops.length ?? stops.value.length)

const unreachable = computed(() => displayPlan.value.firstUnreachableStop)
const isTrial = computed(() => trialActive.value)

const plannedEdgeCount = computed(() => displayLegs.value.reduce((sum, l) => sum + l.edgeIds.length, 0))

function legLabel(leg: LegResult, index: number): string {
  const from = nameOf.value.get(leg.from) ?? leg.from
  const to = nameOf.value.get(leg.to) ?? leg.to
  return `第 ${index + 1} 段 · ${from} → ${to}`
}

function blockerKindLabel(kind: Blocker['kind']): string {
  switch (kind) {
    case 'steps':
      return '台阶'
    case 'closure':
      return '临时封路'
    case 'oneway':
      return '单行'
    default:
      return '不连通'
  }
}

function stepTags(step: RouteStep, leg: LegResult): string[] {
  // 冻结段使用冻结时的条件, 保证"已走过的段保持原决策"
  const conditions = leg.conditionsAtFreeze ?? effectiveConditions.value
  return closureTags(step, closures, conditions, graph)
}

function legStreetGroups(leg: LegResult) {
  return groupSteps(leg.stepsList)
}

function isFrozenLeg(leg: LegResult): boolean {
  return Boolean(leg.frozen)
}

const canFreeze = computed(() => !isTrial.value && activePlan.value.found && activePlan.value.legs.length > 0)

function onFreeze(displayIndex: number) {
  // displayIndex 含冻结段; freezeAfterLeg 只认当前行程内的下标
  freezeAfterLeg(displayIndex - frozenLegs.value.length + 1)
}

const trialDelta = computed(() => {
  if (!trial.value) return null
  if (!trial.value.plan.found) return null
  return trial.value.plan.totalDistanceM
})

</script>

<template>
  <section class="panel" aria-labelledby="route-title">
    <h2 id="route-title">
      <span>03 · 实际路线与限制核对</span>
      <span class="row" style="gap: 6px">
        <span v-if="compareMode" class="pill" :class="activeConditionTab === 'A' ? 'legend-a' : 'legend-b'">
          条件 {{ activeConditionTab }}
        </span>
        <span v-if="isTrial" class="pill trial">试算中</span>
        <span v-if="frozenPrefix" class="pill accent">已定格 {{ frozenPrefix.completedStops }} 站</span>
        <span
          class="pill"
          :class="!stops.length && !frozenPrefix ? '' : displayPlan.found ? 'accent' : 'danger'"
        >
          {{ !stops.length && !frozenPrefix ? '尚未选站' : displayPlan.found ? '可走通' : '走不通' }}
        </span>
      </span>
    </h2>

    <div class="summary-grid" style="margin-bottom: 12px">
      <div class="stat">
        <div class="k">实际总长</div>
        <div class="v">{{ Math.round(totalDistance) }}<small>m</small></div>
      </div>
      <div class="stat">
        <div class="k">台阶合计</div>
        <div class="v">{{ Math.round(totalSteps) }}<small>m</small></div>
      </div>
      <div class="stat">
        <div class="k">已通过必到站</div>
        <div class="v">{{ Math.max(0, reachedStopCount) }}<small>/ {{ stopCount }}</small></div>
      </div>
      <div class="stat">
        <div class="k">经过路段</div>
        <div class="v">{{ plannedEdgeCount }}<small>段</small></div>
      </div>
    </div>

    <div v-if="isTrial && trial" class="banner trial" style="margin-bottom: 12px" role="status">
      <div class="banner-title">
        <span class="pill trial">试算 · 未生效</span>
        松开「{{ trial.label }}」后到达 {{ trial.targetName }}
      </div>
      <p style="margin: 0 0 6px">
        橙色虚线是松开后新增的走法 (实线原本就有)。这只是试算结果, <strong>当前走查条件没有改变</strong>; 结束试算会恢复原路线。
        <template v-if="trial.plan.found">
          试算可走通, 到 {{ trial.targetName }} 约 {{ metres(trialDelta ?? 0) }}。
        </template>
        <template v-else>
          即使松开这一项, {{ trial.targetName }} 仍然到不了。
        </template>
      </p>
      <div class="row">
        <button class="btn small" type="button" @click="clearTrial">结束试算, 恢复原路线</button>
      </div>
    </div>

    <div v-if="unreachable && !isTrial" class="banner danger" style="margin-bottom: 12px" role="alert">
      <div class="banner-title">最早到不了的站: {{ unreachable.name }}</div>
      <p style="margin: 0 0 6px">
        第 {{ unreachable.index + 1 }} 站被挡住, 后面的站暂不评估。当前条件: {{ describeConditions(effectiveConditions) }}。
      </p>
      <div class="blockers" style="margin: 8px 0">
        <h4>挡住连接的限制</h4>
        <ul>
          <li v-for="(blocker, i) in unreachable.blockers" :key="i">
            <span class="tag" :class="blocker.kind === 'steps' ? 'steps' : blocker.kind === 'oneway' ? 'oneway' : 'closure'">
              {{ blockerKindLabel(blocker.kind) }}
            </span>
            {{ blocker.message }}
          </li>
        </ul>
      </div>
      <div>
        <span class="hint" style="font-weight: 600; color: var(--ink)">试松开一项看结果 (仅试算)</span>
        <div class="relax-list">
          <div v-for="option in unreachable.relaxations" :key="option.id" class="relax-row">
            <span>
              <span class="relax-label">{{ option.label }}</span>
              <span class="relax-sub">
                · {{ option.helps ? `单独松开后可打通, 约 ${metres(option.trialDistanceM ?? 0)}` : '单独松开仍打不通' }}
              </span>
            </span>
            <button class="btn small" type="button" @click="runTrial(option.id)">
              试算松开
            </button>
          </div>
          <p v-if="!unreachable.relaxations.length" class="hint">
            当前没有可松开的限制, 该站与起点在街巷结构上不连通。
          </p>
        </div>
      </div>
      <div class="row" style="margin-top: 10px">
        <button class="btn small" type="button" @click="freezeAtBlocked">
          按实际位置定格并继续走查
        </button>
        <span class="hint">定格会把卡点之前走过的段保留下来, 只从当前位置重算剩余段。</span>
      </div>
    </div>

    <div v-if="frozenPrefix" class="banner info" style="margin-bottom: 12px">
      <div class="banner-title">已冻结 {{ frozenPrefix.legs.length }} 段 / {{ frozenPrefix.completedStops }} 站</div>
      <p style="margin: 0 0 6px">
        已走过的段按当时的决策显示 ({{ frozenPrefix.note }}), 从
        「{{ nameOf.get(frozenPrefix.startId) ?? frozenPrefix.startId }}」之后才用当前条件重算。
        <template v-if="frozenPrefix.remainingStops.length">
          剩余必到站: {{ frozenPrefix.remainingStops.map((id) => nameOf.get(id) ?? id).join('、') }}。
        </template>
        <template v-else> 全部必到站已走完。 </template>
      </p>
      <button class="btn small" type="button" @click="resumeFromFrozen">取消定格, 整段重算</button>
    </div>

    <div v-if="!displayLegs.length" class="banner">
      还没有选择必到站。先从上方清单或地图上点选站点, 路线会立刻出现。
    </div>

    <div v-if="displayLegs.length">
      <article
        v-for="(leg, index) in displayLegs"
        :key="`${leg.from}-${leg.to}-${index}`"
        class="leg"
        :class="{ failed: !leg.found, frozen: isFrozenLeg(leg) }"
      >
        <header class="leg-head">
          <span class="leg-title">{{ legLabel(leg, index) }}</span>
          <span v-if="isFrozenLeg(leg)" class="pill accent">已走过 · 冻结</span>
          <span v-else-if="isTrial" class="pill trial">试算</span>
          <span class="leg-meta">
            {{ leg.found ? metres(leg.distanceM) : '无法到达' }}
            <template v-if="leg.found && leg.idealDistanceM > leg.distanceM + 1">
              · 比无限制多绕 {{ metres(leg.distanceM - leg.idealDistanceM) }}
            </template>
          </span>
        </header>

        <div class="leg-body">
          <template v-if="leg.found">
            <table class="step-table">
              <caption class="sr-only">第 {{ index + 1 }} 段逐条路段</caption>
              <thead>
                <tr>
                  <th scope="col">街巷</th>
                  <th scope="col" class="hide-sm">从 → 到</th>
                  <th scope="col" class="num">长度</th>
                  <th scope="col">标记</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="step in leg.stepsList" :key="`${step.edgeId}-${step.from}-${step.to}`">
                  <td>{{ step.street }}</td>
                  <td class="hide-sm">{{ stepNodeNames(step) }}</td>
                  <td class="num">{{ step.lengthM }} m</td>
                  <td>
                    <span
                      v-for="tag in stepTags(step, leg)"
                      :key="tag"
                      class="tag"
                      :class="tag === '台阶' ? 'steps' : tag === '单行路段' ? 'oneway' : tag === '封闭中' ? 'closure' : 'side-open'"
                    >
                      {{ tag }}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>

            <div v-if="leg.detours.length" class="detours">
              <h4>为什么绕路</h4>
              <ul>
                <li v-for="(d, i) in leg.detours" :key="i">{{ d.reason }}</li>
              </ul>
            </div>

            <div v-if="leg.checks.length" class="checks">
              <h4>{{ isFrozenLeg(leg) ? '当时如何满足限制' : '这一段如何满足限制' }}</h4>
              <ul>
                <li v-for="(check, i) in leg.checks" :key="i">{{ check }}</li>
              </ul>
            </div>

            <p v-if="leg.stepsList.length >= 2" class="hint">
              街巷顺序: {{ legStreetGroups(leg).map((g) => `${g.street} (${g.segmentCount} 段)`).join(' → ') }}
            </p>

            <div v-if="canFreeze && !isFrozenLeg(leg)" class="row">
              <button class="btn small" type="button" @click="onFreeze(index)">
                实际已走到 {{ nameOf.get(leg.to) ?? leg.to }}
              </button>
              <span class="hint">把这站之前走过的段冻结, 之后的条件变化只影响剩余段。</span>
            </div>
          </template>

          <template v-else>
            <div class="blockers">
              <h4>卡在这一段</h4>
              <ul>
                <li v-for="(blocker, i) in leg.blockers" :key="i">
                  <span class="tag" :class="blocker.kind === 'steps' ? 'steps' : blocker.kind === 'oneway' ? 'oneway' : 'closure'">
                    {{ blockerKindLabel(blocker.kind) }}
                  </span>
                  {{ blocker.message }}
                </li>
              </ul>
            </div>
            <p class="hint">
              地图上的红圈标出了这些受控路段。上方告警里可以逐项试算, 试算不会改动当前条件。
            </p>
          </template>
        </div>
      </article>
    </div>
  </section>
</template>
