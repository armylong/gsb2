<script setup lang="ts">
import { computed } from 'vue'
import {
  state,
  affectedPlacements,
  issuesOf,
  focusAffected,
  focusNextAffected,
  autoFix,
  endSession,
  revertSession,
} from '../store'
import { formatMm } from '../geometry'

const affected = affectedPlacements

const rows = computed(() =>
  affected.value.map((p) => {
    const type = state.types.find((t) => t.id === p.typeId)
    return {
      id: p.id,
      name: type?.name ?? '牌子',
      board: state.boards.find((b) => b.id === p.boardId)?.name ?? '—',
      issues: issuesOf(p).map((i) => i.message),
      selected: state.selectedId === p.id,
    }
  }),
)
</script>

<template>
  <section v-if="state.session" class="panel session-panel" data-testid="session-panel">
    <h2>
      修改中
      <span class="session-tag">{{ state.session.label }}</span>
    </h2>
    <p class="panel-hint">
      已有布局都保留着。下面这些牌受本次修改影响，可以逐个确认修正，或直接退回修改前。
    </p>

    <div v-if="!rows.length" class="issue-box good">
      <div class="issue-good" data-testid="session-clear">✓ 没有受影响的牌</div>
    </div>
    <ul v-else class="affected-list">
      <li
        v-for="row in rows"
        :key="row.id"
        class="affected-row"
        :class="{ active: row.selected }"
        :data-affected-id="row.id"
        @click="focusAffected(row.id)"
      >
        <div class="affected-head">
          <span class="dot" />
          <strong>{{ row.name }}</strong>
          <span class="affected-board">{{ row.board }}</span>
        </div>
        <div class="affected-issues">{{ row.issues.join('；') }}</div>
        <div class="affected-actions">
          <button
            class="btn small"
            :data-testid="`fix-${row.id}`"
            @click.stop="autoFix(row.id)"
          >
            修正这块
          </button>
        </div>
      </li>
    </ul>

    <div class="btn-grid">
      <button
        v-if="rows.length"
        class="btn"
        data-testid="next-affected"
        @click="focusNextAffected"
      >
        下一块（{{ formatMm(rows.length) }}）
      </button>
      <button class="btn good" data-testid="end-session" @click="endSession">完成</button>
      <button class="btn danger" data-testid="revert-session" @click="revertSession">退回修改前</button>
    </div>
  </section>
</template>
