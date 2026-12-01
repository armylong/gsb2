<script setup lang="ts">
import { computed } from 'vue'
import {
  activeConditionTab,
  clearTrial,
  compare,
  compareMode,
  planA,
  planB,
  setActiveTab,
  trial,
} from '../state'
import { metres } from '../lib/display'
import type { CompareSegment } from '../lib/types'

const report = computed(() => compare.value)

function segText(seg: CompareSegment): string {
  return `${seg.street}: ${seg.fromName} → ${seg.toName}`
}

const activePlan = computed(() => (activeConditionTab.value === 'A' ? planA.value : planB.value))
</script>

<template>
  <section v-if="compareMode" class="panel" aria-labelledby="compare-title">
    <h2 id="compare-title">
      <span>04 · A/B 两套条件对比</span>
      <span class="row" style="gap: 6px">
        <span class="pill legend-a">A</span>
        <span class="pill legend-b">B</span>
      </span>
    </h2>

    <template v-if="report">
      <div class="summary-grid" style="margin-bottom: 12px">
        <div class="stat">
          <div class="k">A 总长</div>
          <div class="v">{{ Math.round(report.distanceA) }}<small>m</small></div>
        </div>
        <div class="stat">
          <div class="k">B 总长</div>
          <div class="v">{{ Math.round(report.distanceB) }}<small>m</small></div>
        </div>
        <div class="stat">
          <div class="k">共用路段</div>
          <div class="v">{{ report.common.length }}<small>段</small></div>
        </div>
        <div class="stat">
          <div class="k">A 独有 / B 独有</div>
          <div class="v">{{ report.onlyA.length }}<small>/ {{ report.onlyB.length }}</small></div>
        </div>
      </div>

      <div v-if="!report.aFound || !report.bFound" class="banner warn" style="margin-bottom: 12px">
        <template v-if="!report.aFound && !report.bFound">A、B 两组都有到不了的站, 对比仅覆盖走通的部分。</template>
        <template v-else-if="!report.aFound">A 组有到不了的站, 对比仅覆盖走通的部分。</template>
        <template v-else>B 组有到不了的站, 对比仅覆盖走通的部分。</template>
      </div>

      <div class="compare-columns">
        <div class="compare-card">
          <h4><span class="legend-swatch" style="border-color: var(--compare-common); width: 18px"></span>共用路段</h4>
          <ul v-if="report.common.length">
            <li v-for="seg in report.common" :key="`c-${seg.edgeId}-${seg.forward}`">
              {{ segText(seg) }}
              <span class="seg-dir">{{ metres(seg.lengthM) }}</span>
            </li>
          </ul>
          <p v-else class="hint">没有共用路段。</p>
        </div>
        <div class="compare-card">
          <h4><span class="legend-swatch" style="border-color: #2f6fb0; width: 18px"></span>仅 A 走</h4>
          <ul v-if="report.onlyA.length">
            <li v-for="seg in report.onlyA" :key="`a-${seg.edgeId}-${seg.forward}`">
              {{ segText(seg) }}
              <span class="seg-dir">{{ metres(seg.lengthM) }}{{ seg.opposite ? ' · 与 B 反向' : '' }}</span>
            </li>
          </ul>
          <p v-else class="hint">A 没有独有路段。</p>
        </div>
        <div class="compare-card">
          <h4><span class="legend-swatch" style="border-color: #a0449a; width: 18px"></span>仅 B 走</h4>
          <ul v-if="report.onlyB.length">
            <li v-for="seg in report.onlyB" :key="`b-${seg.edgeId}-${seg.forward}`">
              {{ segText(seg) }}
              <span class="seg-dir">{{ metres(seg.lengthM) }}{{ seg.opposite ? ' · 与 A 反向' : '' }}</span>
            </li>
          </ul>
          <p v-else class="hint">B 没有独有路段。</p>
        </div>
      </div>

      <div v-if="trial" class="banner trial" style="margin-top: 10px" role="status">
        试算进行中, 地图当前显示的是试算路线; 这里的 A/B 对比仍按正式条件计算。
        <button class="btn small" type="button" style="margin-left: 6px" @click="clearTrial">结束试算</button>
      </div>

      <p class="hint" style="margin-top: 10px">
        比较单位是「实际路段 (edge) + 实际通行方向」, 所以同名街巷拆成多段、或同一段被拆成两截时, 会按真实节点分别高亮, 不会把整条同名街巷一起染色。
      </p>

      <div class="row" style="margin-top: 10px">
        <span class="seg" role="tablist" aria-label="条件组">
          <button
            type="button"
            role="tab"
            :aria-selected="activeConditionTab === 'A'"
            :class="{ on: activeConditionTab === 'A' }"
            @click="setActiveTab('A')"
          >
            编辑 A 组
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeConditionTab === 'B'"
            :class="{ on: activeConditionTab === 'B' }"
            @click="setActiveTab('B')"
          >
            编辑 B 组
          </button>
        </span>
        <span class="hint">
          目前正在编辑 {{ activeConditionTab }} 组 · {{ activePlan.found ? '可走通' : '不通' }}
        </span>
        <button v-if="trial" class="btn small" type="button" @click="clearTrial">结束试算</button>
      </div>

      <div v-if="activePlan.firstUnreachableStop" class="banner danger" style="margin-top: 10px">
        {{ activeConditionTab }} 组最早到不了: {{ activePlan.firstUnreachableStop.name }}
        <span class="hint" style="display: block; margin-top: 4px">
          切到「实际路线」面板可看到具体挡路限制并逐项试算。
        </span>
      </div>
    </template>
  </section>
</template>
