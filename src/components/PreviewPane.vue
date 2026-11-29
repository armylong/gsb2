<script setup lang="ts">
import { computed } from 'vue'
import { columns, draft, resFor } from '../store'
import { fragments } from '../fragments'
import { presets } from '../theme/presets'
import FragmentView from './FragmentView.vue'

const columnData = computed(() =>
  columns.map((c) => {
    const { res, name } = resFor(c.source)
    return { conf: c, res, name }
  }),
)
</script>

<template>
  <div class="preview-pane">
    <div class="preview-cols">
      <div v-for="(col, i) in columnData" :key="i" class="preview-col">
        <div class="col-head">
          <select v-model="col.conf.source">
            <option value="current">当前主题</option>
            <option value="draft" :disabled="!draft">草稿</option>
            <option v-for="p in presets" :key="p.id" :value="p.id">内置 · {{ p.name }}</option>
          </select>
          <select v-model="col.conf.mode">
            <option value="light">普通</option>
            <option value="dark">暗色</option>
          </select>
          <span class="col-name">{{ col.name }}</span>
        </div>
        <FragmentView
          v-for="f in fragments"
          :key="f.id"
          :fragment="f"
          :res="col.res"
          :mode="col.conf.mode"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.preview-cols {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  align-items: start;
}
.col-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
  position: sticky;
  top: -12px;
  background: #eef0f4;
  padding: 6px 0;
  z-index: 2;
}
.col-head select {
  font-size: 12px;
  padding: 3px 4px;
}
.col-name {
  font-size: 12px;
  color: #888;
}
</style>
