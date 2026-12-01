<script setup lang="ts">
import { store, draftReport, draftDirty, committedConflicts } from '../stores/arrange'
import { groupColor, withAlpha } from '../domain/colors'
import { rangeText, specWidth } from '../domain/placement'
import { SEED_HIGHLIGHTS } from '../data/seed'
import NumberRuler from './NumberRuler.vue'
import ExampleHint from './ExampleHint.vue'
import BatchBar from './BatchBar.vue'
import AppIcon from './AppIcon.vue'
import type { LightGroup, Zone } from '../types'

const state = store.state

function specName(specId: string): string {
  return state.specs.find((s) => s.id === specId)?.name ?? specId
}
function widthOf(g: LightGroup): number {
  return specWidth(state.specs, g.specId)
}
function numbersOf(g: LightGroup): number[] {
  const w = widthOf(g)
  return Array.from({ length: w }, (_, i) => g.start + i)
}
function zoneGroups(zoneId: string): LightGroup[] {
  return state.show.groups
    .filter((g) => g.zoneId === zoneId)
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
}
function zoneUsed(zone: Zone): number {
  return zoneGroups(zone.id).reduce((sum, g) => sum + widthOf(g), 0)
}
function zonePct(zone: Zone): number {
  return Math.min(100, Math.round((zoneUsed(zone) / (zone.max - zone.min + 1)) * 100))
}
function zoneCheckedCount(zoneId: string): number {
  return zoneGroups(zoneId).filter((g) => store.isSelected(g.id)).length
}
function toggleZoneAll(zone: Zone): void {
  const ids = zoneGroups(zone.id).map((g) => g.id)
  const allOn = ids.every((id) => store.isSelected(id))
  store.selectZone(zone.id, !allOn)
}
function chipStyle(id: string): Record<string, string> {
  const c = groupColor(id)
  return { background: withAlpha(c, 0.16), color: c, border: `1px solid ${withAlpha(c, 0.42)}` }
}
function onCellClick(zoneId: string, n: number): void {
  store.locateNumber(zoneId, n)
}
</script>

<template>
  <div class="board-main">
    <ExampleHint />

    <div class="card card-pad board-toolbar">
      <div class="legend">
        <span class="legend-item"><span class="legend-swatch lg-occ" />已占用号码（颜色对应灯组）</span>
        <span class="legend-item"><span class="legend-swatch lg-free" />空号（点击反查）</span>
        <span class="legend-item"><span class="legend-swatch lg-range" />越界</span>
        <span class="legend-item"><span class="legend-swatch lg-collision" />撞号</span>
        <span class="legend-item"><span class="legend-swatch lg-draft" />试算通过</span>
      </div>
      <div class="toolbar-spacer" />
      <span v-if="committedConflicts.length" class="badge badge-danger">
        <AppIcon name="warn" :size="13" /> 正式表存在 {{ committedConflicts.length }} 处撞号
      </span>
      <button class="btn btn-cyan" @click="store.loadDemoBatch()">
        <AppIcon name="spark" :size="15" /> 载入演示批次（含锁定 / 排不下）
      </button>
    </div>

    <div class="card table-card">
      <div class="table-scroll">
        <table class="patch-table" aria-label="按分区排列的灯具接线表">
          <thead>
            <tr>
              <th class="cell-check" style="text-align:center">勾选</th>
              <th style="width:84px">分区</th>
              <th style="min-width:230px">灯组</th>
              <th style="min-width:158px">灯具规格</th>
              <th style="width:62px; text-align:center">起始</th>
              <th style="min-width:250px">占用号码</th>
              <th style="width:92px; text-align:center">锁定</th>
              <th style="width:118px; text-align:right">操作</th>
            </tr>
          </thead>

          <tbody v-for="z in state.zones" :key="z.id">
            <!-- 分区段头：名称 / 进度 / 全选 / 号码带 -->
            <tr class="zone-head-row" :id="`zone-${z.id}`">
              <td colspan="8">
                <div class="zone-head">
                  <span class="zone-index">{{ z.order }}</span>
                  <span class="zone-name">{{ z.name }}</span>
                  <span class="zone-range-tag">允许 {{ z.min }}–{{ z.max }} 号</span>
                  <span class="zone-meta">
                    {{ zoneGroups(z.id).length }} 组 · 占用 {{ zoneUsed(z) }}/{{ z.max - z.min + 1 }} 格
                    <template v-if="zoneCheckedCount(z.id)"> · 已勾 {{ zoneCheckedCount(z.id) }}</template>
                  </span>
                  <span class="zone-progress" :title="`占用率 ${zonePct(z)}%`"><i :style="{ width: zonePct(z) + '%' }" /></span>
                  <div class="zone-head-actions">
                    <button
                      type="button"
                      class="check"
                      :class="{ 'is-checked': zoneCheckedCount(z.id) === zoneGroups(z.id).length && zoneGroups(z.id).length > 0 }"
                      :title="zoneCheckedCount(z.id) === zoneGroups(z.id).length ? '取消全选本区' : '全选本区灯组'"
                      @click="toggleZoneAll(z)"
                    >
                      <AppIcon name="check" :size="12" />
                    </button>
                    <span class="zone-meta">全选本区</span>
                  </div>
                </div>
                <NumberRuler
                  :zone="z"
                  :groups="state.show.groups"
                  :specs="state.specs"
                  :draft="draftReport"
                  :highlights="SEED_HIGHLIGHTS"
                  :linked-group-id="state.selectedGroupId"
                  @cell-click="onCellClick"
                />
              </td>
            </tr>

            <!-- 灯组行 -->
            <tr
              v-for="g in zoneGroups(z.id)"
              :id="`group-row-${g.id}`"
              :key="g.id"
              class="group-row"
              :class="{
                'is-active': state.selectedGroupId === g.id,
                'is-drafting': state.draft?.groupId === g.id && draftDirty,
                'is-locked': g.locked,
              }"
              @click="store.selectGroup(g.id)"
            >
              <td class="cell-check" @click.stop>
                <button
                  type="button"
                  class="check"
                  :class="{ 'is-checked': store.isSelected(g.id) }"
                  :aria-label="`勾选 ${g.name}`"
                  @click.stop="store.toggleSelect(g.id)"
                >
                  <AppIcon name="check" :size="12" />
                </button>
              </td>
              <td><span class="zone-meta">{{ z.name }}</span></td>
              <td class="cell-group">
                <div class="group-line">
                  <span class="group-dot" :style="{ background: groupColor(g.id) }" />
                  <span class="group-name" :title="g.name">{{ g.name }}</span>
                  <span v-if="state.draft?.groupId === g.id && draftDirty" class="draft-badge">
                    <AppIcon name="pencil" :size="10" />试算中
                  </span>
                </div>
                <div class="group-id" style="padding-left: 19px">{{ g.id }}</div>
                <div v-if="g.note" class="group-note" :title="g.note">{{ g.note }}</div>
              </td>
              <td class="cell-spec">
                <div class="spec-name">{{ specName(g.specId) }}</div>
                <span class="width-badge">连续占 {{ widthOf(g) }} 号</span>
              </td>
              <td class="cell-start">{{ g.start }}</td>
              <td class="cell-numbers">
                <span class="range-pill">{{ rangeText(g.start, widthOf(g)) }}</span>
                <div class="num-chips">
                  <span v-for="n in numbersOf(g)" :key="n" class="num-chip" :style="chipStyle(g.id)">{{ n }}</span>
                </div>
              </td>
              <td class="cell-lock">
                <button
                  type="button"
                  class="lock-btn"
                  :class="{ 'is-locked': g.locked }"
                  :title="g.locked ? '点击解锁（解锁后才可改位）' : '点击锁定（批量试排跳过）'"
                  @click.stop="store.toggleLock(g.id)"
                >
                  <AppIcon :name="g.locked ? 'lock' : 'unlock'" :size="13" />
                  {{ g.locked ? '已锁' : '锁定' }}
                </button>
              </td>
              <td class="cell-actions">
                <button type="button" class="btn btn-sm" @click.stop="store.selectGroup(g.id)">
                  <AppIcon name="pencil" :size="13" />试改
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <BatchBar />
  </div>
</template>
