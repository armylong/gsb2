<script setup lang="ts">
import { computed } from 'vue'
import { store, draftReport, draftDirty, selectedGroup, lockedCount } from '../stores/arrange'
import { groupColor } from '../domain/colors'
import { rangeText, specWidth } from '../domain/placement'
import AppIcon from './AppIcon.vue'

const g = selectedGroup
const draft = computed(() => store.state.draft)
const report = draftReport
const dirty = draftDirty

const canCommit = computed(() => !!report.value?.valid && dirty.value && !g.value?.locked)

function onStartInput(e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  store.updateDraft({ start: v })
}
function onLookupNumber(e: Event): void {
  const raw = (e.target as HTMLInputElement).value
  store.setLookupField({ number: raw === '' ? '' : Number(raw) })
}
function runLookup(): void {
  store.locateNumber(store.state.lookupZoneId, store.state.lookupNumber)
}
</script>

<template>
  <aside class="side-col inspector" aria-label="灯组试算台">
    <!-- 未选中灯组：号码反查 + 概览 -->
    <section v-if="!g" class="card lookup-card card-pad">
      <h2 class="card-title"><AppIcon name="search" :size="16" /> 号码反查</h2>
      <p class="card-sub">点表里的任意号码格，或在这里按分区 + 号码查询占用灯组。不同分区同号互不冲突。</p>
      <div class="lookup-form">
        <select
          :value="store.state.lookupZoneId"
          aria-label="选择分区"
          @change="store.setLookupField({ zoneId: ($event.target as HTMLSelectElement).value })"
        >
          <option v-for="z in store.state.zones" :key="z.id" :value="z.id">
            {{ z.name }}（{{ z.min }}–{{ z.max }}）
          </option>
        </select>
        <input
          type="number"
          min="1"
          :value="store.state.lookupNumber"
          aria-label="号码"
          placeholder="号码"
          @input="onLookupNumber"
          @keydown.enter="runLookup"
        />
        <button class="btn btn-primary" @click="runLookup"><AppIcon name="search" :size="15" />查</button>
      </div>
      <div v-if="store.state.lookupResultId" class="lookup-result">
        已定位到灯组，详情见下方试算台 / 主表高亮行。
      </div>

      <div class="stat-grid" style="margin-top: 14px">
        <div class="stat-tile accent-amber">
          <div class="v">{{ store.state.show.groups.length }}</div>
          <div class="k">演出版灯组</div>
        </div>
        <div class="stat-tile accent-cyan">
          <div class="v">{{ store.state.zones.length }}</div>
          <div class="k">分区</div>
        </div>
        <div class="stat-tile" style="--x:1">
          <div class="v" :style="{ color: 'var(--red)' }">{{ lockedCount }}</div>
          <div class="k">锁定组</div>
        </div>
      </div>

      <ul class="tip-list" style="margin-top: 14px">
        <li><b>试算不落地：</b>改起始号 / 分区 / 规格只生成预览，点「提交」才写进安排表。</li>
        <li><b>两类问题分开报：</b>橙色 = 超出本区号码范围；红色 = 与其他灯组撞号。</li>
        <li><b>批量试排：</b>勾选多行后用底部批量条，可看到每组排得下 / 排不下的原因。</li>
      </ul>
    </section>

    <!-- 选中灯组：单灯试算 -->
    <section v-else class="card inspector-body">
      <div class="inspector-head">
        <span class="group-dot" :style="{ background: groupColor(g.id) }" />
        <div style="min-width: 0; flex: 1">
          <div class="inspector-title">{{ g.name }}</div>
          <div class="inspector-id">{{ g.id }} · 现占 {{ rangeText(g.start, specWidth(store.state.specs, g.specId)) }}</div>
        </div>
        <span v-if="g.locked" class="lock-flag"><AppIcon name="lock" :size="12" />已锁定</span>
      </div>

      <div v-if="g.note" class="report-line" style="color: var(--text-faint); font-size: 12px">
        <AppIcon name="info" :size="13" style="color: var(--cyan)" /> {{ g.note }}
      </div>

      <div
        class="trial-banner"
        :class="g.locked ? 'is-locked' : dirty ? 'is-dirty' : 'is-idle'"
      >
        <AppIcon :name="g.locked ? 'lock' : dirty ? 'pencil' : 'eye'" :size="15" />
        <span v-if="g.locked">锁定灯组不可直接改位。可先解锁再试算；批量试排也会自动跳过它。</span>
        <span v-else-if="dirty">试算中，<b>尚未提交</b> —— 左侧主表与号码带仍显示原安排，预览投影条显示候选占用。</span>
        <span v-else>当前为已提交位置。修改下方任一字段即开始试算，冲突会实时分开提示。</span>
      </div>

      <div class="field-row">
        <div class="field">
          <label>所属分区</label>
          <select
            :value="draft?.zoneId"
            :disabled="g.locked"
            @change="store.updateDraft({ zoneId: ($event.target as HTMLSelectElement).value })"
          >
            <option v-for="z in store.state.zones" :key="z.id" :value="z.id">
              {{ z.name }}（{{ z.min }}–{{ z.max }}）
            </option>
          </select>
        </div>
        <div class="field">
          <label>起始号码</label>
          <input
            type="number"
            min="1"
            step="1"
            :value="draft?.start"
            :disabled="g.locked"
            @input="onStartInput"
          />
        </div>
      </div>

      <div class="field">
        <label>
          灯具规格
          <span class="hint">决定连续占号宽度</span>
        </label>
        <select
          :value="draft?.specId"
          :disabled="g.locked"
          @change="store.updateDraft({ specId: ($event.target as HTMLSelectElement).value })"
        >
          <option v-for="s in store.state.specs" :key="s.id" :value="s.id">
            {{ s.name }} · 占 {{ s.width }} 号
          </option>
        </select>
      </div>

      <!-- 试算报告：越界 / 撞号分开 -->
      <div v-if="report" class="report-box">
        <div v-if="!report.inputValid" class="report-section is-collision">
          <div class="report-title"><AppIcon name="warn" :size="14" /> 起始号码无效</div>
          <div class="report-line">请输入大于 0 的整数起始号码。</div>
        </div>

        <div v-if="report.rangeViolations.length" class="report-section is-range">
          <div class="report-title"><AppIcon name="warn" :size="14" /> 超出分区允许范围（{{ report.zoneName }} {{ report.zoneMin }}–{{ report.zoneMax }}）</div>
          <div v-for="v in report.rangeViolations" :key="v.direction" class="report-line">
            {{ v.direction === 'above' ? '越过上限' : '低于下限' }}：候选占用到
            <b>{{ report.cells[report.cells.length - 1] ?? '—' }}</b> 号，越界号码
            <span class="issue-num-chips" style="display: inline-flex; margin-left: 4px">
              <span v-for="n in v.numbers" :key="n" class="issue-num range">{{ n }}</span>
            </span>
          </div>
        </div>

        <div v-if="report.collisions.length" class="report-section is-collision">
          <div class="report-title"><AppIcon name="close" :size="14" /> 号码撞号（{{ report.collisions.length }} 格）</div>
          <div v-for="c in report.collisions" :key="`${c.number}-${c.groupId}`" class="collision-item">
            <span class="cn">{{ c.number }} 号</span> 与「<b>{{ c.groupName }}</b>」
            （{{ c.zoneName }} {{ c.occupantRange[0] }}–{{ c.occupantRange[1] }}）占用冲突
          </div>
        </div>

        <div v-if="report.valid" class="report-section is-ok">
          <div class="report-title"><AppIcon name="check" :size="14" /> 试算通过，可提交</div>
          <div class="report-projection">
            候选：{{ report.zoneName }} · 起始 {{ draft?.start }} · 宽度 {{ report.width }} → 占用
            {{ rangeText(draft?.start ?? 0, report.width) }}，无越界、无撞号。
          </div>
        </div>
      </div>

      <div class="inspector-actions">
        <button v-if="g.locked" class="btn btn-cyan" @click="store.toggleLock(g.id)">
          <AppIcon name="unlock" :size="15" /> 解锁此组后试改
        </button>
        <template v-else>
          <button class="btn" @click="store.cancelDraft()">
            <AppIcon name="close" :size="14" /> 取消
          </button>
          <button class="btn btn-primary" :disabled="!canCommit" @click="store.commitDraft()">
            <AppIcon name="check" :size="15" /> 提交改动
          </button>
        </template>
      </div>

      <div v-if="!g.locked" class="report-line" style="font-size: 11.5px; color: var(--text-faint)">
        提交后才会写入演出版；可随时用顶栏「重置示例」恢复。
      </div>
    </section>
  </aside>
</template>
