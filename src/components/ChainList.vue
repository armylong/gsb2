<script setup lang="ts">
import type { ChainRow } from '../lab/types'

defineProps<{
  rows: ChainRow[]
  selectedId: string
}>()

const emit = defineEmits<{
  (e: 'select', id: string): void
}>()

const propItems = (r: ChainRow) => [
  { k: 'position', v: r.position },
  { k: 'z-index', v: r.zIndex },
  { k: 'opacity', v: r.opacity },
  { k: 'transform', v: r.transform },
  { k: 'overflow', v: r.overflow },
  { k: 'isolation', v: r.isolation },
]
</script>

<template>
  <div class="chain">
    <div class="chain-title">
      <span>参照列表 · 从选中元素往外每层</span>
      <span class="chain-count">{{ rows.length }} 层</span>
    </div>
    <p class="chain-tip">点击任意一行，样例中对应元素会同步选中；行与样例角标使用同一个 id。</p>
    <ol class="chain-list">
      <li v-for="(r, i) in rows" :key="r.id + i" class="chain-item-wrap">
        <button
          type="button"
          class="chain-row"
          :class="{ selected: r.id === selectedId, stage: r.isStage }"
          @click="emit('select', r.id)"
        >
          <span class="chain-rail">
            <span class="chain-index">{{ i + 1 }}</span>
            <span v-if="i < rows.length - 1" class="chain-line"></span>
          </span>
          <span class="chain-body">
            <span class="chain-headline">
              <code class="chain-id">{{ r.id }}</code>
              <span class="chain-name">{{ r.name }}</span>
              <span v-if="r.isStage" class="tag tag-stage">舞台边界</span>
              <span v-else-if="r.id === selectedId" class="tag tag-sel">当前选中</span>
            </span>
            <span v-if="r.role" class="chain-role">{{ r.role }}</span>
            <span class="prop-grid">
              <span v-for="p in propItems(r)" :key="p.k" class="prop-chip" :class="{ hot: p.k === 'z-index' || p.k === 'opacity' || p.k === 'transform' || p.k === 'overflow' }">
                <i>{{ p.k }}</i><b>{{ p.v }}</b>
              </span>
            </span>
            <span class="badge-row">
              <span v-if="r.createsContext" class="ctx-badge" :title="r.contextReasons.join('；')">
                ◈ 层叠上下文<span class="ctx-why">：{{ r.contextReasons.join('；') }}</span>
              </span>
              <span v-else class="no-ctx">无层叠上下文</span>
              <span v-if="r.clips" class="clip-badge">✂ 裁切后代（overflow={{ r.overflowUsed }}）</span>
            </span>
          </span>
        </button>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.chain-title { display: flex; align-items: center; justify-content: space-between; font-size: 13px; font-weight: 800; color: var(--ink); }
.chain-count { font-size: 11px; font-weight: 700; color: var(--brand-dark); background: var(--brand-soft); border-radius: 999px; padding: 2px 9px; }
.chain-tip { margin: 5px 0 10px; font-size: 11.5px; line-height: 1.5; color: var(--ink-faint); }
.chain-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0; }
.chain-item-wrap { display: block; }
.chain-row { width: 100%; display: grid; grid-template-columns: 26px 1fr; gap: 8px; text-align: left; border: 1px solid transparent; background: transparent; border-radius: 12px; padding: 7px 8px; cursor: pointer; font: inherit; color: inherit; transition: background .15s, border-color .15s; }
.chain-row:hover { background: var(--bg-soft); }
.chain-row.selected { background: var(--brand-soft); border-color: var(--brand); box-shadow: 0 0 0 1px var(--brand) inset; }
.chain-row.stage { opacity: .92; }
.chain-rail { position: relative; display: flex; flex-direction: column; align-items: center; }
.chain-index { width: 22px; height: 22px; flex: none; border-radius: 50%; background: #fff; border: 1.5px solid var(--line-strong); color: var(--ink-soft); font-size: 11px; font-weight: 800; display: grid; place-items: center; z-index: 1; }
.chain-row.selected .chain-index { background: var(--brand); border-color: var(--brand); color: #fff; }
.chain-line { flex: 1; width: 2px; min-height: 18px; background: var(--line-strong); margin-top: 2px; }
.chain-body { min-width: 0; display: flex; flex-direction: column; gap: 5px; padding-bottom: 8px; }
.chain-headline { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.chain-id { font-family: var(--mono); font-size: 11px; background: #0f172a; color: #e2e8f0; border-radius: 5px; padding: 1px 6px; }
.chain-row.selected .chain-id { background: var(--brand-dark); }
.chain-name { font-size: 13px; font-weight: 750; color: var(--ink); }
.tag { font-size: 10.5px; font-weight: 700; border-radius: 999px; padding: 1px 8px; }
.tag-sel { background: var(--brand); color: #fff; }
.tag-stage { background: #e2e8f0; color: #334155; }
.chain-role { font-size: 11.5px; color: var(--ink-faint); }
.prop-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 4px; }
.prop-chip { display: inline-flex; align-items: baseline; gap: 5px; background: #fff; border: 1px solid var(--line); border-radius: 6px; padding: 2px 7px; font-size: 11px; min-width: 0; }
.prop-chip i { font-style: normal; color: var(--ink-faint); font-family: var(--mono); font-size: 10px; flex: none; }
.prop-chip b { font-weight: 700; color: var(--ink-soft); font-family: var(--mono); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prop-chip.hot { border-color: #c7d2fe; background: #f5f7ff; }
.prop-chip.hot b { color: var(--brand-dark); }
.badge-row { display: flex; flex-wrap: wrap; gap: 5px; }
.ctx-badge { font-size: 10.5px; font-weight: 700; color: #b45309; background: #fef3c7; border: 1px solid #fde68a; border-radius: 6px; padding: 2px 7px; cursor: help; }
.ctx-why { font-weight: 600; opacity: .85; }
.no-ctx { font-size: 10.5px; color: var(--ink-faint); background: var(--bg-soft); border-radius: 6px; padding: 2px 7px; }
.clip-badge { font-size: 10.5px; font-weight: 700; color: #be123c; background: #ffe4e6; border: 1px solid #fecdd3; border-radius: 6px; padding: 2px 7px; }
</style>
