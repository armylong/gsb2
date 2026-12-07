<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  checkFeasibility,
  findConflictingLocks,
  findDistinctSolutions,
  findReferenceSolution,
  orderedTermIds,
  type ConflictResult,
} from '../chem/solver'
import { useStore } from '../store/useStore'
import FormulaRenderer from './FormulaRenderer.vue'

const store = useStore()
const eq = computed(() => store.state.equation)

const feasibility = ref<ReturnType<typeof checkFeasibility> | null>(null)
const conflict = ref<ConflictResult | null>(null)
const reference = ref<number[] | null>(null)
const distinct = ref<{ solutions: number[][]; truncated: boolean } | null>(null)

const termIds = computed(() => orderedTermIds(eq.value))
const termById = computed(() => {
  const map = new Map<string, { formula: string; locked: boolean }>()
  for (const t of [...eq.value.left, ...eq.value.right]) {
    map.set(t.id, { formula: t.formula, locked: t.locked })
  }
  return map
})
const leftCount = computed(() => eq.value.left.length)

function runFeasibility() {
  const result = checkFeasibility(eq.value)
  feasibility.value = result
  conflict.value = result.feasible ? null : findConflictingLocks(eq.value, result.reason!)
}

function runReference() {
  reference.value = findReferenceSolution(eq.value)
}

function runDistinct() {
  distinct.value = findDistinctSolutions(eq.value)
}

function conflictTermLabel(termId: string) {
  return termById.value.get(termId)?.formula ?? termId
}
</script>

<template>
  <div class="panel teacher-panel">
    <h2>教师工具</h2>

    <section>
      <h3>锁定条件检查</h3>
      <p class="muted">
        给若干系数加锁后点检查：若锁定条件下无解，会指出具体是哪几项锁互相冲突。
      </p>
      <button class="primary" @click="runFeasibility">检查锁定是否有解</button>
      <div v-if="feasibility" class="result-box">
        <span v-if="feasibility.feasible" class="tag tag-ok">存在满足锁定的配平</span>
        <template v-else>
          <span class="tag tag-bad">当前锁定条件无解</span>
          <div v-if="feasibility.reason?.kind === 'out-of-range'" class="reason">
            锁定值 {{ feasibility.reason.value }} 超出系数上限
            {{ feasibility.reason.max }}：
            <strong>{{ conflictTermLabel(feasibility.reason.termId) }}</strong>
          </div>
          <div v-else-if="feasibility.reason?.kind === 'inconsistent'" class="reason">
            锁定值在元素守恒方程上互相矛盾。
          </div>
          <div v-else class="reason">
            方程本身可以配平，但在 1～{{ eq.maxCoefficient }}
            的整数范围内找不到满足全部锁定的解。
          </div>
          <div v-if="conflict" class="conflict-list">
            <div>造成冲突的锁定项（移除后即可恢复有解）：</div>
            <ul>
              <li v-for="lock in conflict.conflicting" :key="lock.termId">
                <strong>{{ conflictTermLabel(lock.termId) }}</strong>
                被锁定为 {{ lock.value }}
              </li>
            </ul>
          </div>
        </template>
      </div>
    </section>

    <section>
      <h3>参考解</h3>
      <button @click="runReference">求一组互质整数解</button>
      <div v-if="reference" class="result-box solution">
        <template v-for="(value, i) in reference" :key="termIds[i]">
          <span class="sol-item">
            <span class="sol-coef">{{ value }}</span>
            <FormulaRenderer :formula="termById.get(termIds[i])?.formula ?? ''" />
          </span>
          <span v-if="i === leftCount - 1" class="arrow">→</span>
          <span v-else class="plus">+</span>
        </template>
      </div>
      <div v-else-if="reference === null" class="muted result-box">
        当前上限内没有整数解，或分子式尚未写完整。
      </div>
    </section>

    <section>
      <h3>两组独立解（不只是倍数放大）</h3>
      <p class="muted">
        适用于多解练习：在系数上限 1～{{ eq.maxCoefficient }}
        内枚举两组互质、且彼此不成比例的实际解。
      </p>
      <button @click="runDistinct">寻找两组独立解</button>
      <div v-if="distinct" class="result-box">
        <div v-if="distinct.solutions.length === 0" class="muted">
          上限内没有找到两组独立解（可能只有一组解，或题目结构唯一）。
        </div>
        <div v-for="(sol, idx) in distinct.solutions" :key="idx" class="solution">
          <span class="tag tag-ok">第 {{ idx + 1 }} 组</span>
          <template v-for="(value, i) in sol" :key="termIds[i]">
            <span class="sol-item">
              <span class="sol-coef">{{ value }}</span>
              <FormulaRenderer :formula="termById.get(termIds[i])?.formula ?? ''" />
            </span>
            <span v-if="i === leftCount - 1" class="arrow">→</span>
            <span v-else class="plus">+</span>
          </template>
        </div>
        <div v-if="distinct.truncated" class="muted warn-text">
          搜索达到预算上限，结果可能不完整，可适当调小系数范围后再试。
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
section {
  margin-bottom: 18px;
}

section:last-child {
  margin-bottom: 0;
}

h3 {
  font-size: 14px;
  margin: 0 0 6px;
}

.result-box {
  margin-top: 10px;
  padding: 10px 12px;
  background: var(--bg);
  border-radius: 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.reason {
  flex-basis: 100%;
  margin-top: 6px;
}

.conflict-list {
  flex-basis: 100%;
  margin-top: 6px;
}

.conflict-list ul {
  margin: 6px 0 0;
  padding-left: 20px;
}

.solution {
  row-gap: 8px;
}

.sol-item {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}

.sol-coef {
  font-weight: 700;
  color: var(--primary);
  font-size: 17px;
}

.arrow {
  margin: 0 8px;
  font-weight: 700;
}

.plus {
  color: var(--ink-soft);
}

.warn-text {
  flex-basis: 100%;
  color: var(--warn);
}
</style>
