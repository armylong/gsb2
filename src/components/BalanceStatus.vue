<script setup lang="ts">
import { computed, ref } from 'vue'
import { coefficientGcd, reduceCoefficients } from '../chem/tally'
import type { EquationTerm, ReadonlyEquationState } from '../chem/types'
import { useStore } from '../store/useStore'
import FormulaRenderer from './FormulaRenderer.vue'

const props = defineProps<{
  equation: ReadonlyEquationState
  fullyBalanced: boolean
  hasIncomplete: boolean
}>()

const store = useStore()
const showCompare = ref(false)

const g = computed(() => coefficientGcd(props.equation))
const canReduce = computed(() => props.fullyBalanced && g.value > 1)
const reducedValues = computed(() => reduceCoefficients(props.equation, g.value))

const allTerms = computed<readonly Readonly<EquationTerm>[]>(() => [
  ...props.equation.left,
  ...props.equation.right,
])

function applyReduction() {
  store.applyReducedCoefficients(reducedValues.value)
  showCompare.value = false
}

function coefficientLabel(term: Readonly<EquationTerm>, index: number, reduced: boolean) {
  if (reduced) return reducedValues.value[index] ?? '？'
  return term.coefficient ?? '？'
}
</script>

<template>
  <div class="panel status-panel">
    <div class="status-line">
      <template v-if="hasIncomplete">
        <span class="tag tag-warn">进行中</span>
        <span>还有系数未填或分子式不完整，先补齐再判断是否配平。</span>
      </template>
      <template v-else-if="fullyBalanced && canReduce">
        <span class="tag tag-warn">已平衡 · 可约分</span>
        <span>
          两边已经相等，但所有系数有公因数
          <strong>{{ g }}</strong
          >，可以约成更小的整数。
        </span>
        <button class="primary" @click="showCompare = true">对照约分前后</button>
      </template>
      <template v-else-if="fullyBalanced">
        <span class="tag tag-ok">已配平</span>
        <span>各元素两边原子数全部相等，系数已是互质整数。</span>
      </template>
      <template v-else>
        <span class="tag tag-bad">未配平</span>
        <span>每次只改一个系数，观察右边哪种元素的总数跟着变化。</span>
      </template>
    </div>

    <div v-if="showCompare && canReduce" class="compare-overlay" @click.self="showCompare = false">
      <div class="compare-dialog panel">
        <h2>约分前后对照（公因数 {{ g }}）</h2>
        <div class="compare-col">
          <div class="compare-title">
            <span class="tag tag-warn">约分前（当前）</span>
          </div>
          <div class="compare-eq">
            <template v-for="(term, i) in allTerms" :key="term.id">
              <span class="eq-item">
                <span class="eq-coef">{{ coefficientLabel(term, i, false) }}</span>
                <FormulaRenderer :formula="term.formula" />
              </span>
              <span v-if="i === equation.left.length - 1" class="arrow">→</span>
              <span v-else class="plus">+</span>
            </template>
          </div>
        </div>
        <div class="compare-col">
          <div class="compare-title">
            <span class="tag tag-ok">约分后（互质）</span>
          </div>
          <div class="compare-eq">
            <template v-for="(term, i) in allTerms" :key="term.id">
              <span class="eq-item">
                <span class="eq-coef eq-coef-new">
                  {{ coefficientLabel(term, i, true) }}
                </span>
                <FormulaRenderer :formula="term.formula" />
              </span>
              <span v-if="i === equation.left.length - 1" class="arrow">→</span>
              <span v-else class="plus">+</span>
            </template>
          </div>
        </div>
        <div class="compare-actions">
          <button class="primary" @click="applyReduction">应用约分后的系数</button>
          <button @click="showCompare = false">保留当前系数</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.status-line {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.compare-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
  padding: 24px;
}

.compare-dialog {
  max-width: 880px;
  width: 100%;
}

.compare-col {
  margin: 14px 0;
  padding: 12px 14px;
  background: var(--bg);
  border-radius: 8px;
}

.compare-title {
  margin-bottom: 8px;
}

.compare-eq {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.eq-item {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}

.eq-coef {
  font-weight: 700;
  font-size: 18px;
  color: var(--warn);
}

.eq-coef-new {
  color: var(--ok);
}

.arrow {
  margin: 0 8px;
  font-weight: 700;
}

.plus {
  color: var(--ink-soft);
}

.compare-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
  margin-top: 8px;
}
</style>
