<script setup lang="ts">
import { ui, state, saveDraft } from '../store'
import DraftList from './DraftList.vue'
</script>

<template>
  <template v-if="ui.draftsOpen">
    <div class="drawer-overlay" @click="ui.draftsOpen = false"></div>
    <aside class="drawer" role="dialog" aria-label="本地草稿箱">
      <div class="drawer-head">
        <svg class="icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: var(--brand)">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
          <path d="M17 21v-8H7v8M7 3v5h8" />
        </svg>
        <h2 style="font-size: 16px">本地草稿箱</h2>
        <span class="badge badge-neutral">{{ state.drafts.length }}</span>
        <button class="btn btn-icon modal-close" aria-label="关闭草稿箱" @click="ui.draftsOpen = false">
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="drawer-body">
        <p class="card-sub" style="margin: 0">
          草稿只保存在本浏览器（localStorage），不会上传。带冲突的方案会明确标注为草稿，不能当作算完的时间表导出。
        </p>
        <div style="display: flex; gap: 8px">
          <button class="btn btn-sm btn-primary" style="flex: 1; justify-content: center" @click="saveDraft('A')">把计划 A 存为草稿</button>
          <button class="btn btn-sm btn-primary" style="flex: 1; justify-content: center" @click="saveDraft('B')">把计划 B 存为草稿</button>
        </div>
        <DraftList />
      </div>
    </aside>
  </template>
</template>
