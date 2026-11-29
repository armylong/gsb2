<script setup lang="ts">
import { ref } from 'vue'
import {
  store, currentSlot, addSlot, switchSlot, renameSlot, deleteSlot,
  setAnswersHidden, resetBoard, loadScenario,
} from '../lib/store'
import { SCENARIOS, Scenario } from '../lib/scenarios'

const slot = currentSlot
const editingName = ref(false)
const nameDraft = ref('')

function startRename() {
  nameDraft.value = slot.value.name
  editingName.value = true
}
function commitRename() {
  renameSlot(slot.value.id, nameDraft.value)
  editingName.value = false
}

function loadOne(sc: Scenario) {
  loadScenario(sc.steps, sc.title)
}

const guideOpen = ref<string | null>(null)
function toggleGuide(key: string) {
  guideOpen.value = guideOpen.value === key ? null : key
}
</script>

<template>
  <header class="topbar">
    <div class="topbar__brand">
      <span class="logo">▦</span>
      <div>
        <h1>分数面积板</h1>
        <p>换整块大小，看染色片面积与占比怎么变 · 全程精确分数，不用近似小数</p>
      </div>
    </div>

    <div class="topbar__group">
      <div class="scenarios">
        <button v-for="sc in SCENARIOS" :key="sc.key" class="chip chip--scenario"
                @click="loadOne(sc); toggleGuide(sc.key)">
          {{ sc.title }}
        </button>
      </div>
      <button class="btn" @click="resetBoard">重置板面</button>
    </div>
  </header>

  <div v-for="sc in SCENARIOS" :key="'g'+sc.key">
    <div v-if="guideOpen === sc.key" class="guide">
      <b>{{ sc.title }}</b>
      <ol>
        <li v-for="(g, i) in sc.guide" :key="i">{{ g }}</li>
      </ol>
      <button class="guide__close" @click="guideOpen = null">收起讲解</button>
    </div>
  </div>

  <div class="slotbar">
    <div class="slotbar__tabs">
      <button v-for="s in store.slots" :key="s.id" class="slot-tab"
              :class="{ 'slot-tab--on': s.id === slot.id }"
              @click="switchSlot(s.id)">
        <span class="dot" :class="{ 'dot--hidden': s.answersHidden }"></span>
        {{ s.name }}
      </button>
      <button class="slot-tab slot-tab--add" @click="addSlot">＋ 新学生练习</button>
    </div>

    <div class="slotbar__ops">
      <template v-if="!editingName">
        <button class="btn btn--mini" @click="startRename">重命名</button>
      </template>
      <template v-else>
        <input v-model="nameDraft" class="name-input" @keyup.enter="commitRename" />
        <button class="btn btn--mini" @click="commitRename">确定</button>
      </template>
      <button class="btn btn--mini" :disabled="store.slots.length <= 1"
              @click="deleteSlot(slot.id)">删除此练习</button>
      <button class="btn" :class="{ 'btn--warn': !slot.answersHidden }"
              @click="setAnswersHidden(!slot.answersHidden)">
        {{ slot.answersHidden ? '显示答案' : '收起答案（发给学生）' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.topbar {
  display: flex; justify-content: space-between; align-items: flex-start;
  gap: 16px; flex-wrap: wrap;
}
.topbar__brand { display: flex; gap: 12px; align-items: center; }
.logo {
  font-size: 30px; width: 46px; height: 46px; border-radius: 12px;
  background: #3876d9; color: #fff; display: flex; align-items: center; justify-content: center;
}
h1 { margin: 0; font-size: 20px; color: #212529; }
.topbar__brand p { margin: 2px 0 0; font-size: 12.5px; color: #868e96; }
.topbar__group { display: flex; flex-direction: column; gap: 8px; align-items: flex-end; }
.scenarios { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.chip--scenario {
  border: 1px solid #b197fc; background: #f5f0ff; color: #5f3dc4;
  border-radius: 999px; padding: 5px 12px; cursor: pointer; font-size: 13px;
}
.chip--scenario:hover { background: #e5dbff; }

.guide {
  margin-top: 12px; background: #f5f0ff; border: 1px solid #d0bfff;
  border-radius: 12px; padding: 14px 18px; font-size: 13.5px; color: #40278a;
}
.guide ol { margin: 8px 0; padding-left: 20px; line-height: 1.8; }
.guide__close {
  border: none; background: #5f3dc4; color: #fff; border-radius: 8px;
  padding: 4px 12px; cursor: pointer; font-size: 12px;
}

.slotbar {
  margin-top: 14px; display: flex; justify-content: space-between; align-items: center;
  gap: 12px; flex-wrap: wrap;
  background: #fff; border: 1px solid #e9ecef; border-radius: 12px; padding: 8px 12px;
}
.slotbar__tabs { display: flex; gap: 8px; flex-wrap: wrap; }
.slot-tab {
  border: 1px solid #dee2e6; background: #f8f9fa; border-radius: 10px;
  padding: 6px 14px; cursor: pointer; font-size: 13.5px;
  display: inline-flex; align-items: center; gap: 7px;
}
.slot-tab--on { background: #3876d9; border-color: #3876d9; color: #fff; }
.slot-tab--add { border-style: dashed; color: #3876d9; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #2f9e44; }
.dot--hidden { background: #e8590c; }
.slotbar__ops { display: flex; gap: 8px; align-items: center; }
.name-input {
  border: 1px solid #ced4da; border-radius: 8px; padding: 5px 8px; font-size: 13px;
}
</style>
