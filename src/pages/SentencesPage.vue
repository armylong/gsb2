<script setup lang="ts">
import { computed, ref } from 'vue'
import { SENTENCE_GROUPS, SENTENCE_IDS, getClipDef, type SentenceGroupDef } from '../audio/library'
import { audition } from '../audio/manager'
import { useListKeyboard } from '../composables/useListKeyboard'
import KeyboardHints from '../components/KeyboardHints.vue'
import ActiveClipBar from '../components/ActiveClipBar.vue'
import AuditionButton from '../components/AuditionButton.vue'
import AuditionPlayer from '../components/AuditionPlayer.vue'

const expandedGroupId = ref<string | null>(SENTENCE_GROUPS[0]?.id ?? null)

function toggleGroup(id: string): void {
  expandedGroupId.value = expandedGroupId.value === id ? null : id
}

/** 段落 id -> 所属组 id（键盘切换时自动展开目标组） */
const segmentGroupMap = new Map<string, string>()
for (const g of SENTENCE_GROUPS) for (const sid of g.segmentIds) segmentGroupMap.set(sid, g.id)

useListKeyboard({
  getIds: () => SENTENCE_IDS,
  beforeSwitch: (id) => {
    const gid = segmentGroupMap.get(id)
    if (gid) expandedGroupId.value = gid
  }
})

function isGroupQueue(g: SentenceGroupDef): boolean {
  const q = audition.state.queue
  return !!q && q.ids.length === g.segmentIds.length && q.ids.every((id, i) => id === g.segmentIds[i])
}

/** 组级「从头依次放 / 暂停连读 / 继续连读」按钮 */
function onGroupQueue(g: SentenceGroupDef): void {
  if (audition.state.closed) return
  if (isGroupQueue(g)) {
    const activeId = audition.state.activeId
    const rt = activeId ? audition.runtime(activeId) : null
    if (rt?.status === 'playing') {
      audition.pause()
      return
    }
    if (rt?.status === 'paused' && activeId && audition.state.queue?.ids[audition.state.queue.index] === activeId) {
      audition.resume()
      return
    }
  }
  void audition.playQueue(g.segmentIds, g.title)
}

function groupButtonLabel(g: SentenceGroupDef): string {
  if (!isGroupQueue(g)) return '从头依次播放全部段落'
  const activeId = audition.state.activeId
  const status = activeId ? audition.runtime(activeId).status : null
  if (status === 'playing') return '暂停连读'
  if (status === 'paused') return '继续连读'
  if (audition.state.queue?.finished) return '重新依次播放'
  return '继续依次播放'
}

function groupAriaLabel(g: SentenceGroupDef): string {
  return `${groupButtonLabel(g)}：例句组「${g.title}」共 ${g.segmentIds.length} 段`
}

/** 展开面板里的完整播放器绑定到：本组当前活跃段，否则第一段 */
function playerIdFor(g: SentenceGroupDef): string {
  const activeId = audition.state.activeId
  if (activeId && g.segmentIds.includes(activeId)) return activeId
  return g.segmentIds[0]
}

function progressPct(id: string): number {
  const rt = audition.runtime(id)
  return rt.duration > 0 ? Math.round((rt.position / rt.duration) * 100) : 0
}

const queueIndexInGroup = computed(() => {
  const q = audition.state.queue
  if (!q) return -1
  return SENTENCE_GROUPS.find((g) => isGroupQueue(g))?.segmentIds.indexOf(q.ids[q.index]) ?? -1
})
</script>

<template>
  <div class="page sentences-page">
    <header class="page-head">
      <p class="eyebrow">Course Page 2 · 例句分段</p>
      <h1>例句课：分段试听，或从头依次听</h1>
      <p class="page-sub">
        每个例句拆成若干段落：每段都能单独播放、拖动进度、逐词标亮；
        点「依次播放全部」则按顺序连读，一段结束自动进入下一段。
        在段落中间暂停后拖动进度到任意位置（包括段尾边界），或直接点另一段，
        高亮词句都会与实际播放位置一致。
      </p>
      <KeyboardHints />
    </header>

    <ActiveClipBar source="sentences" />

    <section v-for="g in SENTENCE_GROUPS" :key="g.id" class="group-card card"
      :class="{ 'is-open': expandedGroupId === g.id }">
      <header class="group-head">
        <button
          type="button"
          class="group-title-btn"
          :aria-expanded="expandedGroupId === g.id"
          @click="toggleGroup(g.id)"
        >
          <span class="group-title">
            <span class="group-name">例句《{{ g.title }}》</span>
            <span class="group-scene">{{ g.scene }} · {{ g.segmentIds.length }} 段</span>
          </span>
          <svg class="chevron" :class="{ 'is-rotated': expandedGroupId === g.id }" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <button
          type="button"
          class="btn btn--primary group-queue-btn"
          :aria-label="groupAriaLabel(g)"
          @click="onGroupQueue(g)"
        >
          <svg v-if="isGroupQueue(g) && audition.state.activeId && audition.runtime(audition.state.activeId).status === 'playing'"
               viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <rect x="6" y="5" width="4" height="14" rx="1.4" fill="currentColor" />
            <rect x="14" y="5" width="4" height="14" rx="1.4" fill="currentColor" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M8 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 8 5.5Z" fill="currentColor" />
          </svg>
          {{ groupButtonLabel(g) }}
        </button>
      </header>

      <div v-if="expandedGroupId === g.id" class="group-body">
        <p v-if="isGroupQueue(g) && audition.state.queue" class="queue-strip" role="status">
          连读进度：第 {{ audition.state.queue.index + 1 }} / {{ audition.state.queue.ids.length }} 段
          <span class="queue-dots" aria-hidden="true">
            <i
              v-for="(sid, i) in g.segmentIds"
              :key="sid"
              :class="{
                'is-current': i === queueIndexInGroup && audition.state.queue?.active,
                'is-done': audition.runtime(sid).status === 'ended'
              }"
            ></i>
          </span>
        </p>

        <ol class="segment-list">
          <li v-for="(sid, i) in g.segmentIds" :key="sid" class="segment-row"
              :class="{ 'is-active': audition.state.activeId === sid }">
            <span class="segment-index" aria-hidden="true">{{ i + 1 }}</span>
            <div class="segment-content">
              <p class="segment-text">{{ getClipDef(sid).text }}</p>
              <div class="segment-mini-progress" aria-hidden="true">
                <span :style="{ width: `${progressPct(sid)}%` }"
                      :data-status="audition.runtime(sid).status"></span>
              </div>
              <p class="segment-status">
                <template v-if="audition.runtime(sid).status === 'loading'">准备中…</template>
                <template v-else-if="audition.runtime(sid).status === 'playing'">播放中</template>
                <template v-else-if="audition.runtime(sid).status === 'paused'">已暂停</template>
                <template v-else-if="audition.runtime(sid).status === 'error'">
                  读取失败：{{ audition.runtime(sid).error }}
                </template>
                <template v-else-if="audition.runtime(sid).status === 'ended'">本段已完成</template>
                <template v-else>可单独试听</template>
              </p>
            </div>
            <AuditionButton :id="sid" size="md" />
          </li>
        </ol>

        <div class="segment-player-wrap">
          <p class="segment-player-title">
            说明与逐词标亮 · {{ getClipDef(playerIdFor(g)).title }}
          </p>
          <AuditionPlayer :id="playerIdFor(g)" />
        </div>
      </div>
    </section>
  </div>
</template>
