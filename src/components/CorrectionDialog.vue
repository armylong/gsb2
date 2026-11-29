<script setup lang="ts">
import { computed, reactive } from 'vue'
import { makePreview } from '../store'
import type { MatchConfig, TeamId, TimelineEntry } from '../engine/types'

const props = defineProps<{
  entry: TimelineEntry
  config: MatchConfig
}>()

const emit = defineEmits<{
  confirm: [eventId: string, patch: { winner: TeamId; note: string }]
  cancel: []
}>()

const ev = props.entry.event
if (ev.kind !== 'rally') throw new Error('只能更正回合记录')

const form = reactive({
  winner: ev.winner as TeamId,
  note: ev.note,
})

const preview = computed(() => makePreview(ev.id, { winner: form.winner, note: form.note }))

const name = (id: string | null | undefined) =>
  id ? [...props.config.players.A, ...props.config.players.B].find((p) => p.id === id)?.name ?? id : '—'

const roleText = (r: { server: { playerId: string } | null; receiver: { playerId: string } | null; gameIndex: number; score: string } | null) =>
  r ? `局${r.gameIndex + 1} ${r.score} 发:${name(r.server?.playerId)} 接:${name(r.receiver?.playerId)}` : '（进不了原局，待人工重放）'
</script>

<template>
  <div class="mask" @click.self="emit('cancel')">
    <div class="dialog">
      <h3>更正回合 #{{ entry.index + 1 }}（局{{ entry.stateAfter.gameIndex + 1 }}）</h3>
      <p class="old">
        原记录：{{ config.teamNames[ev.winner] }}得分<template v-if="ev.note">，备注「{{ ev.note }}」</template>
      </p>

      <label>
        得分方
        <select v-model="form.winner">
          <option value="A">{{ config.teamNames.A }}</option>
          <option value="B">{{ config.teamNames.B }}</option>
        </select>
      </label>
      <label>
        备注
        <input v-model="form.note" />
      </label>

      <div class="preview" v-if="preview">
        <h4>更正影响预览（{{ preview.diffs.length }} 条记录变化）</h4>
        <p v-if="!preview.diffs.length" class="ok">后续记录不受影响。</p>
        <ul>
          <li v-for="d in preview.diffs" :key="d.eventId">
            <div class="row"><span class="dim">曾记：</span>{{ roleText(d.before) }}</div>
            <div class="row"><span class="dim">现算：</span>{{ roleText(d.after) }}</div>
          </li>
        </ul>
        <p v-if="preview.newlyPending.length" class="warn-text">
          {{ preview.newlyPending.length }} 条记录因局已打完进不了原局，将保留待人工重放。
        </p>
        <p v-if="preview.restored.length" class="ok">
          {{ preview.restored.length }} 条原待重放记录将回到时间线。
        </p>
      </div>

      <div class="actions">
        <button @click="emit('cancel')">取消</button>
        <button class="primary" @click="emit('confirm', ev.id, { winner: form.winner, note: form.note })">
          确认更正
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
}
.dialog {
  background: #1e1e1e;
  border: 1px solid #444;
  border-radius: 8px;
  padding: 16px 20px;
  width: 560px;
  max-height: 80vh;
  overflow: auto;
}
.old {
  color: #999;
  font-size: 13px;
}
label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: #bbb;
  margin-bottom: 10px;
}
input,
select {
  background: #141414;
  color: #eee;
  border: 1px solid #444;
  border-radius: 4px;
  padding: 6px 8px;
}
.preview {
  border-top: 1px solid #333;
  margin-top: 8px;
  padding-top: 8px;
}
.preview h4 {
  margin: 0 0 6px;
  font-size: 13px;
}
.preview ul {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 220px;
  overflow: auto;
}
.preview li {
  border-bottom: 1px dashed #333;
  padding: 4px 0;
  font-size: 13px;
}
.row .dim {
  color: #777;
}
.ok {
  color: #7ef0c1;
  font-size: 13px;
}
.warn-text {
  color: #ffd23f;
  font-size: 13px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}
</style>
