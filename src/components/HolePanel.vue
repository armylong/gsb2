<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ClothProject, HoleVisit } from '../domain/types'
import { visitsAtHole } from '../domain/storage'

const props = defineProps<{
  project: ClothProject
  holeId: number | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'focus-thread', threadId: string, stitchId: string): void
  (e: 'add-knot', holeId: number, threadIds: string[]): void
  (e: 'remove-knot', knotId: string): void
}>()

const visits = computed<HoleVisit[]>(() =>
  props.holeId === null ? [] : visitsAtHole(props.project, props.holeId),
)

const knot = computed(() =>
  props.holeId === null
    ? undefined
    : props.project.knots.find((k) => k.holeId === props.holeId),
)

// 扎结默认勾选当前经过该孔的所有线;切换孔时重新初始化
const picked = ref<Set<string>>(new Set())

watch(
  () => props.holeId,
  () => {
    picked.value = new Set(visits.value.map((v) => v.threadId))
  },
  { immediate: true },
)

function togglePick(threadId: string): void {
  const next = new Set(picked.value)
  if (next.has(threadId)) next.delete(threadId)
  else next.add(threadId)
  picked.value = next
}

function dirText(dir: HoleVisit['dir']): string {
  return dir === 'down' ? '正面 → 反面' : '反面 → 正面'
}

const threadsAtHole = computed(() => {
  const ids = [...new Set(visits.value.map((v) => v.threadId))]
  return ids
    .map((id) => props.project.threads.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => Boolean(t))
})
</script>

<template>
  <aside v-if="holeId !== null" class="hole-panel">
    <header>
      <h3>{{ holeId }} 号孔的全部穿过记录</h3>
      <button class="close" @click="emit('close')">×</button>
    </header>

    <p v-if="visits.length === 0" class="muted">
      还没有线穿过这个孔。用"追加针脚"模式点孔即可下针。
    </p>

    <ul v-else class="visit-list">
      <li
        v-for="(v, idx) in visits"
        :key="v.stitchId"
        class="visit-item"
        :style="{ borderLeftColor: v.threadColor }"
      >
        <div class="visit-main">
          <span class="dot" :style="{ background: v.threadColor }" />
          <b>{{ v.threadName }}</b>
          的第 {{ v.order }} 针
          <span class="dir-text">{{ dirText(v.dir) }}</span>
        </div>
        <div class="visit-sub">
          这是该孔第 {{ idx + 1 }} 次被穿过
          <button class="mini" @click="emit('focus-thread', v.threadId, v.stitchId)">
            转到这根线查看
          </button>
        </div>
      </li>
    </ul>

    <section class="knot-box">
      <h4>扎结(画面相交不算打结,只有这里记录的才算连接)</h4>
      <div v-if="knot" class="knot-exists">
        已在 {{ knot.holeId }} 号孔扎结,连接:
        <b>{{
          knot.threadIds
            .map((id) => project.threads.find((t) => t.id === id)?.name ?? id)
            .join('、')
        }}</b>
        <button class="mini danger" @click="emit('remove-knot', knot.id)">拆除扎结</button>
      </div>
      <template v-else>
        <p v-if="threadsAtHole.length < 2" class="muted">
          至少要有两根线同时经过此孔,才能扎结。
        </p>
        <div v-else>
          <label v-for="t in threadsAtHole" :key="t.id" class="pick-line">
            <input
              type="checkbox"
              :checked="picked.has(t.id)"
              @change="togglePick(t.id)"
            />
            <span class="dot" :style="{ background: t.color }" />
            {{ t.name }}
          </label>
          <button
            class="primary small"
            :disabled="picked.size < 2"
            @click="emit('add-knot', holeId, [...picked])"
          >
            在 {{ holeId }} 号孔扎结
          </button>
        </div>
      </template>
    </section>
  </aside>
</template>

<style scoped>
.hole-panel {
  border: 1px solid #cfd8df;
  border-radius: 14px;
  background: #fff;
  padding: 14px 16px;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}
h3 {
  margin: 0;
  font-size: 15px;
}
h4 {
  margin: 14px 0 8px;
  font-size: 13px;
  color: #5b6b78;
}
.close {
  border: none;
  background: none;
  font-size: 20px;
  cursor: pointer;
  color: #7a8794;
}
.muted {
  color: #7a8794;
  font-size: 13px;
}
.visit-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.visit-item {
  border-left: 4px solid #ccc;
  background: #f7f9fa;
  border-radius: 0 8px 8px 0;
  padding: 8px 10px;
  font-size: 13px;
}
.visit-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.visit-sub {
  margin-top: 4px;
  color: #7a8794;
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dir-text {
  color: #44525d;
  background: #eef2f4;
  border-radius: 6px;
  padding: 1px 7px;
}
.dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}
.knot-box {
  border-top: 1px dashed #cfd8df;
  margin-top: 12px;
  padding-top: 4px;
}
.knot-exists {
  font-size: 13px;
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.pick-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  margin: 4px 0;
}
.mini {
  border: 1px solid #b9c4cc;
  background: #fff;
  border-radius: 7px;
  padding: 2px 7px;
  font-size: 12px;
  cursor: pointer;
}
.mini.danger {
  color: #b3261e;
  border-color: #ddb0ac;
}
.primary {
  margin-top: 8px;
  border: none;
  background: #1f6fb2;
  color: #fff;
  border-radius: 8px;
  padding: 6px 14px;
  cursor: pointer;
  font-weight: 600;
}
.primary.small {
  padding: 4px 12px;
  font-size: 13px;
}
.primary:disabled {
  background: #b6c6d3;
  cursor: not-allowed;
}
</style>
