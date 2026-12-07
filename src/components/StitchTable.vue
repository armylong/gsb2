<script setup lang="ts">
import { computed } from 'vue'
import type { StitchConflict, Thread } from '../domain/types'
import { sideAfterStitch, sideBeforeStitch } from '../domain/geometry'

const props = defineProps<{
  thread: Thread
  conflicts: StitchConflict[]
  playIndex: number
  totalHoles: number
}>()

const emit = defineEmits<{
  (e: 'toggle-dir', stitchId: string): void
  (e: 'remove', stitchId: string): void
  (e: 'insert-before', index: number): void
  (e: 'fix-insert', payload: { boundaryIndex: number; holeId: number }): void
  (e: 'locate', stitchId: string): void
}>()

const conflictByIndex = computed(() => {
  const map = new Map<number, StitchConflict>()
  for (const c of props.conflicts) {
    if (c.threadId === props.thread.id) map.set(c.index, c)
  }
  return map
})

function sideName(side: 'front' | 'back' | null): string {
  if (side === 'front') return '正面'
  if (side === 'back') return '反面'
  return '—'
}

function repeatCount(index: number): number {
  const target = props.thread.stitches[index].holeId
  return props.thread.stitches.slice(0, index + 1).filter((s) => s.holeId === target).length
}

function onFix(boundaryIndex: number, event: Event): void {
  const holeId = Number((event.target as HTMLSelectElement).value)
  emit('fix-insert', { boundaryIndex, holeId })
}

const holeOptions = computed(() => Array.from({ length: props.totalHoles }, (_, i) => i + 1))
</script>

<template>
  <div class="stitch-table">
    <table v-if="thread.stitches.length">
      <thead>
        <tr>
          <th class="c-order">针序</th>
          <th class="c-hole">孔号</th>
          <th class="c-dir">穿针方向</th>
          <th class="c-side">穿前线头</th>
          <th class="c-side">穿后线头</th>
          <th class="c-note">备注</th>
          <th class="c-ops">操作</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="(stitch, i) in thread.stitches" :key="stitch.id">
          <tr
            v-if="conflictByIndex.get(i - 1)"
            class="conflict-row"
          >
            <td colspan="7">
              <span class="conflict-msg">
                ⚠ {{ conflictByIndex.get(i - 1)?.message }}
              </span>
              <span class="fix-tools">
                学生处理:
                <button class="mini" @click="emit('toggle-dir', stitch.id)">
                  把第{{ i + 1 }}针改向
                </button>
                <label class="fix-select">
                  在
                  <select
                    :value="stitch.holeId"
                    @change="onFix(i - 1, $event)"
                  >
                    <option v-for="h in holeOptions" :key="h" :value="h">{{ h }}号孔</option>
                  </select>
                  补一针
                </label>
              </span>
            </td>
          </tr>
          <tr
            :class="{
              current: i === playIndex,
              passed: i < playIndex,
            }"
          >
            <td class="c-order">{{ i + 1 }}</td>
            <td class="c-hole">
              <button class="hole-link" @click="emit('locate', stitch.id)">
                {{ stitch.holeId }}号
              </button>
              <span v-if="repeatCount(i) > 1" class="repeat-tag">第{{ repeatCount(i) }}次</span>
            </td>
            <td class="c-dir">
              <button
                class="dir-btn"
                :class="stitch.dir"
                @click="emit('toggle-dir', stitch.id)"
                :title="'点击翻转穿针方向'"
              >
                {{ stitch.dir === 'down' ? '↓ 正面→反面' : '↑ 反面→正面' }}
              </button>
            </td>
            <td class="c-side">{{ sideName(sideBeforeStitch(thread.stitches, i)) }}</td>
            <td class="c-side">{{ sideName(sideAfterStitch(stitch)) }}</td>
            <td class="c-note">{{ stitch.note ?? '' }}</td>
            <td class="c-ops">
              <button class="mini" @click="emit('insert-before', i)">前面补针</button>
              <button class="mini danger" @click="emit('remove', stitch.id)">剪掉</button>
            </td>
          </tr>
        </template>
      </tbody>
    </table>
    <p v-else class="empty-hint">
      这根线还没有针脚。点上方"在布板上追加针脚",然后点一个编号孔开始。
    </p>
  </div>
</template>

<style scoped>
.stitch-table {
  overflow-x: auto;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-size: 13px;
}
th,
td {
  border: 1px solid #d8dee3;
  padding: 6px 8px;
  text-align: left;
  white-space: nowrap;
}
th {
  background: #eef2f4;
  color: #44525d;
  font-weight: 600;
}
tr.current {
  background: #fff4d6;
}
tr.passed {
  color: #7d8891;
}
tr.conflict-row {
  background: #fdecec;
}
.conflict-row td {
  border: 1.5px solid #e02828;
}
.conflict-msg {
  color: #c02020;
  font-weight: 600;
  margin-right: 12px;
}
.fix-tools {
  font-size: 12.5px;
  color: #5b6b78;
}
.fix-select select {
  margin: 0 4px;
  padding: 2px 4px;
}
.hole-link {
  border: none;
  background: none;
  color: #1f6fb2;
  font-weight: 700;
  cursor: pointer;
  padding: 0;
  font-size: 13px;
}
.repeat-tag {
  margin-left: 6px;
  font-size: 11px;
  color: #b3401f;
  font-weight: 700;
}
.dir-btn {
  border: 1px solid #b9c4cc;
  border-radius: 8px;
  padding: 3px 8px;
  cursor: pointer;
  font-size: 12.5px;
  font-weight: 600;
}
.dir-btn.down {
  background: #e8f0fb;
  color: #23578a;
}
.dir-btn.up {
  background: #fdf0e3;
  color: #9a5a1d;
}
.mini {
  border: 1px solid #b9c4cc;
  background: #fff;
  border-radius: 7px;
  padding: 2px 7px;
  font-size: 12px;
  cursor: pointer;
  margin-right: 4px;
}
.mini:hover {
  background: #f0f4f7;
}
.mini.danger {
  color: #b3261e;
  border-color: #ddb0ac;
}
.empty-hint {
  color: #7a8794;
  font-size: 13px;
  padding: 14px;
  text-align: center;
  background: #f7f9fa;
  border-radius: 10px;
}
</style>
