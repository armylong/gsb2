<script setup lang="ts">
import { state, saveReference, removeReference, selectReference, toggleRefVisible } from '../core/store'
</script>

<template>
  <section class="card">
    <header class="card-head">
      <h2>参照参数</h2>
      <button class="btn-primary-mini" @click="saveReference">＋ 保存当前为参照</button>
    </header>
    <div class="card-body">
      <p v-if="state.refs.length === 0" class="ref-empty">
        调好一组椭圆后点「保存当前为参照」。之后改振幅或移偏置，两张图上会留下紫色虚线参照，
        配合刻度锁定可区分<strong>形状变化</strong>（振幅/相位）与<strong>中心移动</strong>（直流偏移）。
      </p>
      <ul v-else class="ref-list">
        <li
          v-for="r in state.refs"
          :key="r.id"
          class="ref-item"
          :class="{ selected: (state.selectedRefId ?? state.refs[0]?.id) === r.id }"
          @click="selectReference(r.id)"
        >
          <span class="ref-swatch" :class="{ off: !r.visible }"></span>
          <div class="ref-meta">
            <div class="ref-name">{{ r.name }}</div>
            <div class="ref-params">
              A₁ {{ r.params.ch1.amplitude.toFixed(2) }} · φ₁ {{ r.params.ch1.phaseDeg.toFixed(0) }}° · DC₁ {{ r.params.ch1.offset.toFixed(2) }}<br />
              A₂ {{ r.params.ch2.amplitude.toFixed(2) }} · φ₂ {{ r.params.ch2.phaseDeg.toFixed(0) }}° · DC₂ {{ r.params.ch2.offset.toFixed(2) }} · f₂ {{ r.params.ch2.frequency.toFixed(2) }}Hz
            </div>
          </div>
          <div class="ref-actions" @click.stop>
            <button
              class="icon-btn"
              :title="r.visible ? '隐藏叠加' : '显示叠加'"
              @click="toggleRefVisible(r.id)"
            >
              {{ r.visible ? '👁' : '🚫' }}
            </button>
            <button class="icon-btn danger" title="删除参照" @click="removeReference(r.id)">✕</button>
          </div>
        </li>
      </ul>
      <p v-if="state.refs.length > 0" class="ref-hint">
        点击条目在下方「参照对比」中查看差值；眼睛控制虚线是否叠加。最多保留本次会话内的参照。
      </p>
    </div>
  </section>
</template>

<style scoped>
.btn-primary-mini {
  font-size: 11.5px;
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid rgba(141, 85, 214, 0.55);
  background: rgba(141, 85, 214, 0.18);
  color: #d9c6f7;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
}
.btn-primary-mini:hover {
  background: rgba(141, 85, 214, 0.32);
}
.ref-empty {
  margin: 0;
  font-size: 12px;
  line-height: 1.75;
  color: var(--ink-3);
}
.ref-empty strong {
  color: var(--ink-1);
  font-weight: 600;
}
.ref-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ref-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: rgba(13, 22, 40, 0.5);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.ref-item:hover {
  border-color: rgba(141, 85, 214, 0.5);
}
.ref-item.selected {
  border-color: rgba(141, 85, 214, 0.8);
  background: rgba(141, 85, 214, 0.1);
}
.ref-swatch {
  width: 14px;
  height: 14px;
  margin-top: 3px;
  border-radius: 4px;
  flex: none;
  background: repeating-linear-gradient(45deg, #8d55d6 0 3px, #b794f4 3px 6px);
}
.ref-swatch.off {
  background: rgba(148, 163, 184, 0.25);
}
.ref-meta {
  min-width: 0;
  flex: 1;
}
.ref-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-1);
  margin-bottom: 2px;
}
.ref-params {
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--ink-3);
}
.ref-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.icon-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--field);
  color: var(--ink-2);
  font-size: 11px;
  cursor: pointer;
  line-height: 1;
  padding: 0;
}
.icon-btn:hover {
  border-color: var(--ink-3);
}
.icon-btn.danger:hover {
  border-color: var(--bad);
  color: var(--bad);
}
.ref-hint {
  margin: 9px 0 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--ink-3);
}
</style>
