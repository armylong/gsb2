<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from '../store/useStore'
import TermCard from './TermCard.vue'

const store = useStore()
const equation = computed(() => store.state.equation)
</script>

<template>
  <div class="panel editor">
    <div class="editor-grid">
      <div class="side-column">
        <div class="side-header">
          <h2>反应物（左边）</h2>
          <button @click="store.addTerm('left')">＋ 加一项</button>
        </div>
        <div class="term-list">
          <TermCard
            v-for="term in equation.left"
            :key="term.id"
            :term="term"
            side="left"
            :highlighted="store.state.highlightedTermIds.includes(term.id)"
            :selected-element="store.state.selectedElement"
          />
          <div v-if="equation.left.length === 0" class="muted empty">
            还没有项，点“加一项”开始写。
          </div>
          <div v-if="equation.left.length > 1" class="join-hint">各项以加号连接</div>
        </div>
      </div>

      <div class="reaction-arrow" aria-label="生成">
        <span>→</span>
      </div>

      <div class="side-column">
        <div class="side-header">
          <h2>生成物（右边）</h2>
          <button @click="store.addTerm('right')">＋ 加一项</button>
        </div>
        <div class="term-list">
          <TermCard
            v-for="term in equation.right"
            :key="term.id"
            :term="term"
            side="right"
            :highlighted="store.state.highlightedTermIds.includes(term.id)"
            :selected-element="store.state.selectedElement"
          />
          <div v-if="equation.right.length === 0" class="muted empty">
            还没有项，点“加一项”开始写。
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.editor-grid {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 14px;
  align-items: start;
}

.side-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.side-header h2 {
  margin: 0;
}

.term-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.reaction-arrow {
  font-size: 28px;
  font-weight: 700;
  color: var(--ink-soft);
  padding-top: 42px;
}

.empty {
  padding: 18px;
  border: 1px dashed var(--line);
  border-radius: var(--radius);
  text-align: center;
}

.join-hint {
  font-size: 12px;
  color: var(--ink-soft);
  text-align: center;
}

@media (max-width: 860px) {
  .editor-grid {
    grid-template-columns: 1fr;
  }
  .reaction-arrow {
    padding-top: 0;
    text-align: center;
    transform: rotate(90deg);
  }
}
</style>
