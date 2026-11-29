<script setup lang="ts">
import { store, resolveConflict, dismissConflict } from '../store'
</script>

<template>
  <div v-if="store.conflicts.length" class="overlay">
    <div class="modal">
      <h3>与先前确认的关系冲突</h3>
      <p class="hint">以下判断需要先处理；其他组的核对不受影响，可稍后再回来。</p>
      <div v-for="c in store.conflicts" :key="c.id" class="conflict">
        <p>{{ c.message }}</p>
        <p v-if="c.blockingPairs.length" class="pairs">
          冲突的独立确认：{{ c.blockingPairs.map((k) => k.replace('|', ' ↔ ')).join('；') }}
        </p>
        <div class="actions">
          <button
            v-if="c.blockingPairs.length"
            class="danger"
            @click="resolveConflict(c.id, c.blockingPairs)"
          >撤回这些独立确认并继续归群</button>
          <button class="plain" @click="dismissConflict(c.id)">先放着，继续核对其他组</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; background: rgba(17, 24, 39, 0.4); display: flex; align-items: center; justify-content: center; z-index: 50; }
.modal { background: #fff; border-radius: 12px; padding: 20px; max-width: 520px; width: 90%; }
h3 { margin: 0 0 6px; font-size: 15px; }
.hint { font-size: 12.5px; color: #6b7280; margin: 0 0 10px; }
.conflict { border: 1px solid #fecaca; background: #fef2f2; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; font-size: 13px; }
.pairs { color: #b91c1c; font-size: 12.5px; }
.actions { display: flex; gap: 8px; margin-top: 8px; }
.danger { background: #b91c1c; color: #fff; border: none; border-radius: 6px; padding: 6px 12px; cursor: pointer; font-size: 13px; }
.plain { background: #fff; border: 1px solid #d1d5db; border-radius: 6px; padding: 6px 12px; cursor: pointer; font-size: 13px; }
</style>
