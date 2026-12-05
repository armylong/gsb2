<script setup lang="ts">
import { computed, ref } from 'vue'
import { CASES, TRICKY_CASES, VERIFY_CASES } from '../data/cases'
import CaseRunner from '../components/CaseRunner.vue'

const activeId = ref<string>(CASES[0].id)
const activeCase = computed(() => CASES.find((c) => c.id === activeId.value) ?? CASES[0])

function select(id: string): void {
  activeId.value = id
  window.scrollTo({ top: 0, behavior: 'smooth' })
}
</script>

<template>
  <div class="cases-view">
    <div class="cases-intro panel">
      <h2>内置样例库</h2>
      <p>
        上组是<b>只靠类名很难猜优先</b>的陷阱（改名失效、:where 零权重、属性/状态复合）；
        下组是带<b>标准答案</b>的浏览器核验样例——点「运行浏览器核验」会真实读取
        <code>getComputedStyle</code> 逐条判定。每个样例都能关规则、换顺序，并用「恢复试验」一键还原。
      </p>
    </div>

    <section class="case-group">
      <h3 class="case-group-title"><span class="group-bar bar-tricky"></span>一、类名很难猜的优先例子（先玩）</h3>
      <div class="case-chips">
        <button
          v-for="c in TRICKY_CASES"
          :key="c.id"
          type="button"
          class="case-chip"
          :class="{ active: activeId === c.id }"
          @click="select(c.id)"
        >
          <span class="case-chip-title">{{ c.title }}</span>
          <span class="case-chip-tag">{{ c.tagline }}</span>
        </button>
      </div>
    </section>

    <section class="case-group">
      <h3 class="case-group-title"><span class="group-bar bar-verify"></span>二、浏览器结果 + 说明可现场核验</h3>
      <div class="case-chips">
        <button
          v-for="c in VERIFY_CASES"
          :key="c.id"
          type="button"
          class="case-chip"
          :class="{ active: activeId === c.id }"
          @click="select(c.id)"
        >
          <span class="case-chip-title">{{ c.title }}</span>
          <span class="case-chip-tag">{{ c.tagline }}</span>
        </button>
      </div>
    </section>

    <CaseRunner :key="activeCase.id" :case-def="activeCase" />
  </div>
</template>

<style>
.cases-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.cases-intro {
  padding: 16px 18px;
}
.cases-intro h2 {
  font-size: 18px;
  font-weight: 900;
  margin-bottom: 6px;
}
.cases-intro p {
  font-size: 13px;
  color: var(--ink-2);
  line-height: 1.8;
  max-width: 980px;
}
.case-group {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.case-group-title {
  font-size: 14px;
  font-weight: 900;
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--ink);
}
.group-bar {
  width: 5px;
  height: 17px;
  border-radius: 3px;
}
.bar-tricky {
  background: #d97706;
}
.bar-verify {
  background: var(--accent);
}
.case-chips {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 10px;
}
.case-chip {
  text-align: left;
  border: 1px solid var(--line);
  background: var(--panel);
  border-radius: 12px;
  padding: 11px 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: all 0.15s ease;
  box-shadow: var(--shadow-sm);
}
.case-chip:hover {
  border-color: var(--accent);
  transform: translateY(-1px);
  box-shadow: var(--shadow);
}
.case-chip.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: 0 0 0 2px rgba(79, 70, 229, 0.15);
}
.case-chip-title {
  font-size: 13px;
  font-weight: 900;
  color: var(--ink);
  line-height: 1.45;
}
.case-chip.active .case-chip-title {
  color: var(--accent-ink);
}
.case-chip-tag {
  font-size: 11.5px;
  color: var(--ink-3);
  line-height: 1.5;
}
</style>
