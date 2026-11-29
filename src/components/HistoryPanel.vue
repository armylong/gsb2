<script setup lang="ts">
import {
  currentSlot, undo, redo, canUndo, canRedo, jumpTo,
} from '../lib/store'

const slot = currentSlot
</script>

<template>
  <section class="panel">
    <div class="head">
      <h2 class="panel__title">操作历史与面积式</h2>
      <div class="head__btns">
        <button class="btn" :disabled="!canUndo" @click="undo">↩ 退一步</button>
        <button class="btn" :disabled="!canRedo" @click="redo">↪ 重做</button>
      </div>
    </div>

    <ol class="history">
      <li v-for="(h, i) in slot.history" :key="i"
          class="history__item"
          :class="{
            'history__item--current': i === slot.index,
            'history__item--redo': i > slot.index,
          }"
          @click="jumpTo(i)">
        <div class="history__step">
          <span class="history__no">{{ i + 1 }}</span>
          <span class="history__action">{{ h.action }}</span>
          <span v-if="i === slot.index" class="tag tag--now">当前</span>
          <span v-else-if="i > slot.index" class="tag">可重做</span>
        </div>
        <ul class="history__expr">
          <li v-for="(line, k) in h.expression" :key="k">{{ line }}</li>
        </ul>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.panel {
  background: #fff; border: 1px solid #e9ecef; border-radius: 12px; padding: 16px;
}
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.panel__title { font-size: 15px; margin: 0; color: #343a40; }
.head__btns { display: flex; gap: 8px; }
.history { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.history__item {
  border: 1px solid #e9ecef; border-radius: 10px; padding: 9px 12px;
  cursor: pointer; transition: background .12s;
}
.history__item:hover { background: #f8f9fa; }
.history__item--current {
  border-color: #3876d9; background: #f0f6ff;
}
.history__item--redo { opacity: .55; }
.history__step { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.history__no {
  width: 20px; height: 20px; border-radius: 50%;
  background: #343a40; color: #fff; font-size: 12px;
  display: inline-flex; align-items: center; justify-content: center;
}
.history__item--current .history__no { background: #3876d9; }
.history__action { font-weight: 600; color: #343a40; }
.tag {
  font-size: 11px; background: #e9ecef; color: #868e96;
  border-radius: 999px; padding: 1px 8px;
}
.tag--now { background: #3876d9; color: #fff; }
.history__expr {
  margin: 6px 0 0; padding-left: 28px;
  font-size: 12.5px; color: #5c6470; line-height: 1.65;
  font-family: ui-serif, 'Songti SC', serif;
}
</style>
