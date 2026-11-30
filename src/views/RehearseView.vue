<script setup lang="ts">
import { computed, ref } from 'vue'
import { fmt, plannedMsOf } from '../domain/engine'
import {
  buildReport,
  clock,
  confirmCurrent,
  currentIndex,
  currentRemainingMs,
  currentSegment,
  currentSpentMs,
  endRehearsal,
  ignoredClockMs,
  jumpSpeaker,
  jumpToSegment,
  mode,
  pauseRehearsal,
  plannedMs,
  released,
  remainingPlannedMs,
  resumeRehearsal,
  segments,
  speakers,
  startFromSegment,
  startRehearsal,
  status,
  totalElapsedMs,
  ui,
  rewindCurrent,
  skipCurrent,
} from '../domain/store'

const speakerGroups = computed(() => {
  const groups: {
    speaker: (typeof speakers.value)[number]
    items: { index: number; segment: (typeof segments.value)[number] }[]
  }[] = []
  for (const speaker of speakers.value) {
    const items = segments.value
      .map((segment, index) => ({ segment, index }))
      .filter((item) => item.segment.speakerId === speaker.id)
    if (items.length) groups.push({ speaker, items })
  }
  return groups
})

const currentBarPct = computed(() => {
  const segment = currentSegment.value
  if (!segment) return 0
  const total = segment.estimatedSeconds * 1000
  if (total <= 0) return 100
  return Math.min(100, (currentSpentMs.value / total) * 100)
})

const currentOver = computed(() => currentRemainingMs.value <= 0 && currentSpentMs.value > 0)
const showStartPicker = ref(false)
const startChoice = ref<string>('')

const totalPlan = computed(() => plannedMs.value)
const elapsedTotal = computed(() => totalElapsedMs.value)
const totalProgress = computed(() => {
  const planned = totalPlan.value
  if (planned <= 0) return 0
  return Math.min(100, (elapsedTotal.value / planned) * 100)
})

const startOptions = computed(() =>
  segments.value.map((s, i) => ({
    id: s.id,
    label: `${i + 1}. ${s.title}`,
    speaker: speakers.value.find((sp) => sp.id === s.speakerId)?.name ?? '',
  })),
)

function beginFromChosen(): void {
  if (!startChoice.value) return
  showStartPicker.value = false
  startFromSegment(startChoice.value)
}

function quickStart(): void {
  if (ui.startSegmentId) startFromSegment(ui.startSegmentId)
  else startRehearsal()
}

function segmentState(segmentId: string): 'done' | 'current' | 'upcoming' {
  if (currentSegment.value?.id === segmentId) return 'current'
  const idx = segments.value.findIndex((s) => s.id === segmentId)
  return idx < currentIndex.value && status.value !== 'idle' ? 'done' : 'upcoming'
}

function speakerTimeLabel(speakerId: string): string {
  const list = segments.value.filter((s) => s.speakerId === speakerId)
  return fmt(plannedMsOf(list))
}

const report = computed(() => {
  void ui.frame
  return buildReport()
})
</script>

<template>
  <div class="rehearse">
    <aside class="sidebar">
      <div class="sidebar-head">
        <h2>出场顺序</h2>
        <span class="chip" :class="status === 'running' ? 'live' : status === 'paused' ? 'paused' : status === 'ended' ? 'ended' : ''">
          <span v-if="status === 'running'" class="pulse" />
          {{ status === 'running' ? '进行中' : status === 'paused' ? '已暂停' : status === 'ended' ? '已结束' : '未开始' }}
        </span>
      </div>
      <div class="outline scroll-thin">
        <template v-for="group in speakerGroups" :key="group.speaker.id">
          <div class="outline-speaker">
            <span class="speaker-dot" :style="{ background: group.speaker.color }" />
            {{ group.speaker.name }}
            <span class="role">{{ group.speaker.role }} · {{ speakerTimeLabel(group.speaker.id) }}</span>
          </div>
          <button
            v-for="item in group.items"
            :key="item.segment.id"
            class="outline-item"
            :class="{
              current: currentSegment?.id === item.segment.id,
              done: segmentState(item.segment.id) === 'done',
            }"
            @click="status === 'idle' ? (ui.startSegmentId = item.segment.id) : jumpToSegment(item.segment.id)"
          >
            <span class="num">{{ item.index + 1 }}</span>
            <span class="name">{{ item.segment.title }}</span>
            <span class="est">{{ item.segment.estimatedSeconds }}s</span>
            <span class="flags">
              <span v-if="item.segment.advance === 'skip'" class="mini-flag skip">跳</span>
              <span
                v-if="(report?.rows.find((r) => r.id === item.segment.id)?.rewinds ?? 0) > 0"
                class="mini-flag rewind"
                >回</span
              >
            </span>
          </button>
        </template>
      </div>
    </aside>

    <section class="stage">
      <div class="stage-head">
        <div class="clock" :class="{ over: currentOver }">
          <span class="label">本段剩余</span>
          <span class="value">{{ currentOver ? '+' + fmt(currentSpentMs - (currentSegment?.estimatedSeconds ?? 0) * 1000) : fmt(currentRemainingMs) }}</span>
        </div>
        <div class="divider" />
        <div class="clock">
          <span class="label">累计</span>
          <span class="value">{{ fmt(totalElapsedMs) }}</span>
        </div>
        <div class="divider" />
        <div class="clock">
          <span class="label">全程剩余</span>
          <span class="value">{{ fmt(remainingPlannedMs) }}</span>
        </div>

        <div class="spacer" />

        <span
          v-if="currentSegment"
          class="chip"
          :class="currentSegment.advance === 'auto' ? 'auto' : currentSegment.advance === 'skip' ? 'skip' : 'manual'"
        >
          {{ currentSegment.advance === 'auto' ? '接着播' : currentSegment.advance === 'skip' ? '计划跳过' : '等手动确认' }}
        </span>
        <span v-if="mode === 'auto'" class="chip" :class="status === 'running' ? 'live' : ''">
          <span v-if="status === 'running'" class="pulse" />
          自动推进
        </span>
      </div>

      <div v-if="currentSegment" class="prompt-card scroll-thin">
        <div class="prompt-meta">
          <span class="prompt-index">
            第 {{ currentIndex + 1 }} / {{ segments.length }} 段 · 计划 {{ currentSegment.estimatedSeconds }}s
          </span>
          <span
            class="chip"
            :style="{
              color: speakers.find((s) => s.id === currentSegment!.speakerId)?.color,
              borderColor: 'transparent',
            }"
          >
            <span
              class="speaker-dot"
              :style="{ background: speakers.find((s) => s.id === currentSegment!.speakerId)?.color }"
            />
            {{ speakers.find((s) => s.id === currentSegment!.speakerId)?.name }}
          </span>
        </div>

        <div class="cue-strip">
          <span class="cue-tag">提示</span>
          <span>{{ currentSegment.cue || '（未填提示条）' }}</span>
        </div>

        <h1 class="prompt-title">{{ currentSegment.title }}</h1>
        <div class="prompt-body">{{ currentSegment.text }}</div>

        <div class="prompt-timebar">
          <div class="timebar-row">
            <span>本段</span>
            <div class="track" :class="{ over: currentOver }">
              <i :style="{ width: currentBarPct + '%' }" />
            </div>
            <span class="val" :class="currentOver ? 'over' : 'rem'">
              {{ fmt(currentSpentMs) }} / {{ fmt(currentSegment.estimatedSeconds * 1000) }}
            </span>
          </div>
          <div class="timebar-row">
            <span>全程</span>
            <div class="track" :class="{ over: elapsedTotal > totalPlan }">
              <i :style="{ width: totalProgress + '%' }" />
            </div>
            <span class="val">{{ fmt(elapsedTotal) }} / {{ fmt(totalPlan) }}</span>
          </div>
        </div>
      </div>

      <div v-else class="empty-stage">
        <div>
          <p>讲稿还没有段落。</p>
          <button class="btn primary" @click="ui.view = 'edit'">去写稿</button>
        </div>
      </div>

      <div class="controls">
        <template v-if="status === 'idle'">
          <div style="display: flex; gap: 9px; align-items: center; flex-wrap: wrap">
            <button class="btn primary" @click="quickStart">
              开始排练
              <span class="start-hint">{{ ui.startSegmentId ? '从选定段落' : '从头' }}</span>
            </button>
            <button class="btn" @click="showStartPicker = !showStartPicker">从指定段落起步 ▾</button>
          </div>
          <div v-if="showStartPicker" class="start-picker">
            <select v-model="startChoice" class="select">
              <option value="" disabled>选择起步段落</option>
              <option v-for="opt in startOptions" :key="opt.id" :value="opt.id">
                {{ opt.label }} — {{ opt.speaker }}
              </option>
            </select>
            <button class="btn small primary" :disabled="!startChoice" @click="beginFromChosen">
              起步
            </button>
          </div>
        </template>

        <template v-else-if="status === 'running'">
          <button class="btn" @click="pauseRehearsal">
            暂停 <kbd>Space</kbd>
          </button>
          <button class="btn primary" @click="confirmCurrent">
            {{ mode === 'auto' ? '确认推进' : '确认下一段' }} <kbd>→</kbd>
          </button>
          <button class="btn" @click="rewindCurrent">回退一段 <kbd>←</kbd></button>
          <button class="btn" @click="skipCurrent">跳过 <kbd>S</kbd></button>
        </template>

        <template v-else-if="status === 'paused'">
          <button class="btn primary" @click="resumeRehearsal">继续 <kbd>Space</kbd></button>
          <button class="btn" @click="confirmCurrent">确认下一段 <kbd>→</kbd></button>
          <button class="btn" @click="rewindCurrent">回退一段 <kbd>←</kbd></button>
          <button class="btn" @click="skipCurrent">跳过 <kbd>S</kbd></button>
        </template>

        <template v-else>
          <button class="btn primary" @click="ui.view = 'report'">查看报告</button>
        </template>

        <div class="spacer" />

        <div class="speaker-jumps">
          <button
            v-for="speaker in speakers"
            :key="speaker.id"
            class="btn small subtle"
            :disabled="status === 'idle'"
            :title="'跳到 ' + speaker.name"
            @click="jumpSpeaker(speaker.id)"
          >
            <span class="speaker-dot" :style="{ background: speaker.color }" />
            {{ speaker.name }}
          </button>
        </div>

        <button
          v-if="status === 'running' || status === 'paused'"
          class="btn small danger"
          @click="endRehearsal"
        >
          结束
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.start-hint {
  font-size: 11px;
  opacity: 0.7;
  font-weight: 500;
}

.start-picker {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--bg-panel);
}

.start-picker .select {
  width: 260px;
  padding: 6px 9px;
  font-size: 12.5px;
}

.speaker-jumps {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
</style>
