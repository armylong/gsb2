<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { BUILTIN_MANUALS } from '../data/manuals'
import {
  formatTime,
  isDirty,
  openCompare,
  redo,
  resetManual,
  saveActive,
  store,
  switchManual,
  undo,
} from '../store/doc'

const session = computed(() => store.sessions[store.activeManualId])

function onReset(): void {
  const ok = window.confirm(
    '将当前手册恢复为内置初始目录吗？\n工作区里未保存的调整会丢失；已经保存到本地的基线不会被覆盖（再次点保存才会更新）。',
  )
  if (ok) resetManual()
}
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark"><Icon name="layers" :size="22" /></span>
      <div class="brand-text">
        <h1>工坊指引 · 目录重排台</h1>
        <p>校内工坊指引网页 · Vue 3 + TypeScript 本地版</p>
      </div>
    </div>

    <nav class="manual-tabs" role="tablist" aria-label="内置手册">
      <button
        v-for="m in BUILTIN_MANUALS"
        :key="m.id"
        type="button"
        role="tab"
        :aria-selected="store.activeManualId === m.id"
        class="manual-tab"
        :class="{ active: store.activeManualId === m.id }"
        :title="m.tagline"
        @click="switchManual(m.id)"
      >
        <Icon name="book" :size="15" />
        <span class="manual-tab__name">{{ m.name }}</span>
      </button>
    </nav>

    <div class="top-actions">
      <span class="save-state" :class="{ dirty: isDirty }" :title="isDirty ? '工作区相对上次保存有改动' : '与已保存内容一致'">
        <i class="state-dot"></i>
        <template v-if="isDirty">有未保存改动</template>
        <template v-else-if="store.savedAt[store.activeManualId]">已保存 {{ formatTime(store.savedAt[store.activeManualId]) }}</template>
        <template v-else>内置手册 · 尚未保存</template>
      </span>

      <div class="action-group">
        <button
          type="button"
          class="tool-btn"
          title="撤销一组调整（Ctrl/Cmd + Z）"
          :disabled="session.past.length === 0"
          @click="undo()"
        >
          <Icon name="undo" :size="16" /><span>撤销</span>
        </button>
        <button
          type="button"
          class="tool-btn"
          title="重做（Ctrl/Cmd + Shift + Z）"
          :disabled="session.future.length === 0"
          @click="redo()"
        >
          <Icon name="redo" :size="16" /><span>重做</span>
        </button>
      </div>

      <button type="button" class="tool-btn" title="查看前后对比" @click="openCompare()">
        <Icon name="columns" :size="16" /><span>对比</span>
      </button>

      <button
        type="button"
        class="tool-btn tool-btn--practice"
        title="两个引导练习：多选放入折叠章、误越固定分隔页"
        @click="store.practiceCenterOpen = true"
      >
        <Icon name="target" :size="16" /><span>练习</span>
        <i v-if="store.practice" class="practice-dot"></i>
      </button>

      <button type="button" class="tool-btn icon-only" title="操作与规则说明" @click="store.helpOpen = true">
        <Icon name="keyboard" :size="17" />
      </button>

      <button type="button" class="tool-btn icon-only" title="恢复内置初始目录" @click="onReset">
        <Icon name="reset" :size="16" />
      </button>

      <button type="button" class="save-btn" title="保存到浏览器本地（Ctrl/Cmd + S），刷新后可继续" @click="saveActive()">
        <Icon name="save" :size="16" />
        保存本地
      </button>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 18px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  flex-wrap: wrap;
  z-index: 20;
}

.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  flex: none;
}

.brand-mark {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: linear-gradient(135deg, var(--brand) 0%, var(--brand-deep) 100%);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 12px rgba(31, 95, 168, 0.3);
}

.brand-text h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.brand-text p {
  margin: 1px 0 0;
  font-size: 11.5px;
  color: var(--ink-faint);
  white-space: nowrap;
}

.manual-tabs {
  display: inline-flex;
  gap: 4px;
  background: var(--bg-grid);
  border: 1px solid var(--line);
  border-radius: 11px;
  padding: 4px;
  flex: none;
}

.manual-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  border-radius: 8px;
  padding: 7px 13px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-soft);
  cursor: pointer;
  transition: all 0.12s ease;
  white-space: nowrap;
}

.manual-tab:hover {
  color: var(--brand);
}

.manual-tab.active {
  background: var(--panel);
  color: var(--brand-deep);
  box-shadow: var(--shadow-sm);
}

.top-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.save-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-faint);
  margin-right: 2px;
  white-space: nowrap;
}

.state-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 0 3px var(--ok-soft);
}

.save-state.dirty {
  color: var(--accent-deep);
  font-weight: 700;
}

.save-state.dirty .state-dot {
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.action-group {
  display: inline-flex;
  gap: 4px;
}

.tool-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--line-strong);
  background: var(--panel);
  color: var(--ink-soft);
  border-radius: 9px;
  padding: 7px 11px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.12s ease;
  white-space: nowrap;
}

.tool-btn:hover:not(:disabled) {
  border-color: var(--brand);
  color: var(--brand);
  background: var(--brand-soft);
}

.tool-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.tool-btn.icon-only {
  padding: 7px 9px;
}

.tool-btn--practice {
  border-color: #ecc891;
  color: var(--accent-deep);
  background: var(--accent-soft);
}

.tool-btn--practice:hover {
  border-color: var(--accent);
  background: #f9e6c8;
  color: var(--accent-deep);
}

.practice-dot {
  position: absolute;
  top: -3px;
  right: -3px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--danger);
  border: 2px solid var(--panel);
}

.save-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: none;
  border-radius: 9px;
  padding: 8px 16px;
  font-size: 13.5px;
  font-weight: 800;
  color: #fff;
  background: linear-gradient(135deg, var(--brand) 0%, var(--brand-deep) 100%);
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(31, 95, 168, 0.28);
  transition: transform 0.12s ease, box-shadow 0.12s ease, filter 0.12s ease;
  white-space: nowrap;
}

.save-btn:hover {
  filter: brightness(1.06);
  box-shadow: 0 5px 16px rgba(31, 95, 168, 0.36);
  transform: translateY(-1px);
}

.save-btn:active {
  transform: translateY(0);
}

@media (max-width: 1180px) {
  .brand-text p {
    display: none;
  }
  .save-state {
    display: none;
  }
}
</style>
