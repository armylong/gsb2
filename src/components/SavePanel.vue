<script setup lang="ts">
// 教师自填目标的本地命名存档；工作区本身也会自动保存（见 store 的 watch）
import { state, actions } from '../state/store'

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function onSave(): void {
  actions.saveNamedTarget()
}

function onDelete(id: string, name: string): void {
  if (window.confirm(`删除本地存档「${name}」？当前工作区不受影响。`)) {
    actions.deleteNamedSave(id)
  }
}
</script>

<template>
  <section class="card save-card">
    <header class="sv-head">
      <h2>本地目标存档</h2>
      <span class="sv-auto">工作区自动保存 · 重开可恢复目标与试摆</span>
    </header>
    <div class="sv-save-row">
      <input
        v-model="state.saveName"
        type="text"
        class="sv-input"
        maxlength="40"
        placeholder="给当前三张目标起个名字（可选）"
        aria-label="存档名称"
        @keydown.enter="onSave"
      />
      <button type="button" class="btn btn-primary" @click="onSave">保存当前目标</button>
    </div>
    <ul v-if="state.saves.length" class="sv-list">
      <li v-for="rec in state.saves" :key="rec.id" class="sv-item">
        <div class="sv-meta">
          <span class="sv-name" :title="rec.name">{{ rec.name }}</span>
          <span class="sv-time">{{ formatTime(rec.createdAt) }}</span>
        </div>
        <div class="sv-ops">
          <button type="button" class="btn btn-soft btn-sm" @click="actions.loadNamedSave(rec.id)">载入</button>
          <button type="button" class="btn btn-ghost btn-sm btn-danger-text" @click="onDelete(rec.id, rec.name)">删除</button>
        </div>
      </li>
    </ul>
    <p v-else class="sv-empty">还没有命名存档。调好一组目标后点“保存当前目标”，它只存在这台浏览器里。</p>
  </section>
</template>

<style scoped>
.save-card {
  padding: 14px 16px;
}
.sv-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.sv-head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
  color: #0f172a;
}
.sv-auto {
  font-size: 11.5px;
  color: #94a3b8;
}
.sv-save-row {
  display: flex;
  gap: 8px;
}
.sv-input {
  flex: 1;
  min-width: 0;
  border: 1.5px solid #e2e8f0;
  border-radius: 10px;
  padding: 9px 12px;
  font-size: 13px;
  color: #0f172a;
  background: #f8fafc;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.sv-input:focus {
  outline: none;
  border-color: #818cf8;
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.18);
  background: #fff;
}
.sv-list {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 240px;
  overflow-y: auto;
}
.sv-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 8px 10px;
  background: #f8fafc;
}
.sv-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sv-name {
  font-size: 13px;
  font-weight: 700;
  color: #1e293b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sv-time {
  font-size: 11px;
  color: #94a3b8;
}
.sv-ops {
  display: flex;
  gap: 6px;
  flex: none;
}
.btn-sm {
  padding: 5px 10px;
  font-size: 12px;
}
.sv-empty {
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: #94a3b8;
}
</style>
