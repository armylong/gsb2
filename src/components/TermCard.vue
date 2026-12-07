<script setup lang="ts">
import { computed } from 'vue'
import { parseFormula } from '../chem/parser'
import type { EquationTerm, Side } from '../chem/types'
import { useStore } from '../store/useStore'
import FormulaRenderer from './FormulaRenderer.vue'

const props = defineProps<{
  term: EquationTerm
  side: Side
  highlighted: boolean
  selectedElement: string | null
}>()

const store = useStore()
const parsed = computed(() => parseFormula(props.term.formula))

const coefficientValue = computed({
  get: () => props.term.coefficient ?? '',
  set: (raw: number | string) => {
    if (raw === '' || raw === null) {
      store.setCoefficient(props.term.id, null)
      return
    }
    const value = Number(raw)
    if (Number.isInteger(value)) store.setCoefficient(props.term.id, value)
  },
})

function onFormulaInput(event: Event) {
  store.setFormula(props.term.id, (event.target as HTMLInputElement).value)
}
</script>

<template>
  <div class="term-card" :class="{ highlight: highlighted }">
    <div class="coefficient-cell">
      <button
        class="step"
        :disabled="term.locked || (term.coefficient ?? 0) <= 1"
        title="减 1"
        @click="store.nudgeCoefficient(term.id, -1)"
      >
        −
      </button>
      <input
        v-model.number="coefficientValue"
        class="coefficient"
        type="number"
        min="1"
        :max="store.state.equation.maxCoefficient"
        :disabled="term.locked"
        :title="term.locked ? '该系数已由老师锁定' : '填写系数（不会改动分子式下标）'"
        inputmode="numeric"
      />
      <button
        class="step"
        :disabled="
          term.locked ||
          (term.coefficient ?? 0) >= store.state.equation.maxCoefficient
        "
        title="加 1"
        @click="store.nudgeCoefficient(term.id, 1)"
      >
        +
      </button>
    </div>

    <div class="formula-cell">
      <FormulaRenderer :formula="term.formula" />
      <input
        class="formula-input"
        type="text"
        :value="term.formula"
        placeholder="分子式，如 H2O、Ca(OH)2"
        @input="onFormulaInput"
      />
      <div v-if="!parsed.ok" class="formula-error">
        <span class="tag tag-bad">不完整</span>
        <span class="error-message">
          位置 {{ parsed.error?.index ?? 0 }}：{{ parsed.error?.message }}
        </span>
      </div>
      <div v-if="selectedElement && parsed.ok" class="contribution-hint">
        <template v-if="(parsed.atoms[selectedElement] ?? 0) > 0">
          每个分子含 <strong>{{ parsed.atoms[selectedElement] }}</strong> 个
          <strong>{{ selectedElement }}</strong>
        </template>
        <template v-else>
          该分子不含 <strong>{{ selectedElement }}</strong>，不参与这一行的计数
        </template>
      </div>
    </div>

    <div class="term-actions">
      <button
        class="lock-btn"
        :class="{ locked: term.locked }"
        :title="term.locked ? '解除锁定' : '锁定当前系数作为提示'"
        @click="store.toggleLock(term.id)"
      >
        {{ term.locked ? '🔒 已锁' : '🔓 锁定' }}
      </button>
      <button class="ghost remove-btn" title="删除该项" @click="store.removeTerm(term.id)">
        ✕
      </button>
    </div>
  </div>
</template>

<style scoped>
.term-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: #fff;
  transition: box-shadow 0.15s, border-color 0.15s;
}

.term-card.highlight {
  border-color: #ca8a04;
  box-shadow: 0 0 0 2px var(--highlight);
  background: #fffdf0;
}

.coefficient-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.coefficient {
  width: 56px;
  text-align: center;
  font-size: 17px;
  font-weight: 600;
}

.step {
  width: 34px;
  height: 24px;
  padding: 0;
  font-size: 15px;
  line-height: 1;
}

.formula-cell {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.formula-input {
  width: 100%;
  max-width: 260px;
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
}

.formula-error {
  display: flex;
  align-items: center;
  gap: 8px;
}

.error-message {
  color: var(--bad);
  font-size: 13px;
}

.contribution-hint {
  font-size: 12.5px;
  color: var(--ink-soft);
  background: var(--bg);
  border-radius: 6px;
  padding: 2px 8px;
  width: fit-content;
}

.term-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}

.lock-btn {
  font-size: 12.5px;
  padding: 3px 9px;
}

.lock-btn.locked {
  background: var(--lock-soft);
  border-color: var(--lock);
  color: var(--lock);
}

.remove-btn {
  font-size: 13px;
  color: var(--ink-soft);
}
</style>
