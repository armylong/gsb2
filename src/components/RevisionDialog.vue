<script setup lang="ts">
import { computed, ref } from 'vue'
import { diffScripts } from '../domain/diff'
import { engine, released } from '../domain/store'
import type { Script, SegmentChange } from '../domain/types'

const props = defineProps<{ next: Script }>()
const emit = defineEmits<{ accept: []; reject: [] }>()

const diff = computed(() =>
  diffScripts(released.value ?? props.next, props.next, engine.value?.currentSegmentId() ?? null),
)

const showRaw = ref(false)

const groups = computed(() => {
  const g: { key: SegmentChange['kind']; title: string; items: SegmentChange[] }[] = [
    { key: 'added', title: '新增段落', items: diff.value.added },
    { key: 'removed', title: '删除段落', items: diff.value.removed },
    { key: 'modified', title: '改写段落', items: diff.value.modified },
    { key: 'moved', title: '调整顺序', items: diff.value.moved },
  ]
  return g.filter((x) => x.items.length > 0)
})

function kindLabel(kind: SegmentChange['kind']): string {
  return kind === 'added' ? '新增' : kind === 'removed' ? '删除' : kind === 'moved' ? '调序' : '改写'
}

const currentVerdict = computed(() => diff.value.current)

function colorFor(name: string): string {
  const source = released.value ?? props.next
  return source.speakers.find((s) => s.name === name)?.color ?? '#888'
}
</script>

<template>
  <div class="overlay" @click.self="emit('reject')">
    <div class="dialog" role="dialog" aria-modal="true">
      <div class="dialog-head">
        <h2>接收改稿 · v{{ next.revision }}</h2>
        <p>
          {{ diff.summary }}。排练仍停留在 v{{ released?.revision }}，确认接收后才会切换到本版。
        </p>
      </div>

      <div class="dialog-body scroll-thin">
        <div v-if="currentVerdict" class="verdict" :class="currentVerdict.canContinue ? 'ok' : 'block'">
          <div class="icon">{{ currentVerdict.canContinue ? '✓' : '!' }}</div>
          <div>
            <h4>
              {{ currentVerdict.canContinue ? '可接着当前段' : '当前段不能直接接着播' }}
            </h4>
            <p>{{ currentVerdict.reason }}</p>
            <p v-if="!currentVerdict.canContinue && currentVerdict.fallbackTitle" style="margin-top: 5px">
              将落到：
              <b style="color: var(--text)">{{ currentVerdict.fallbackTitle }}</b>
            </p>
          </div>
        </div>

        <div v-if="diff.speakerNotes.length" class="change-group">
          <header>讲者变化</header>
          <div class="change-row">
            <div class="cr-detail">
              <div v-for="(note, i) in diff.speakerNotes" :key="i">{{ note }}</div>
            </div>
          </div>
        </div>

        <div v-for="group in groups" :key="group.key" class="change-group">
          <header>
            {{ group.title }}
            <span class="tag" :class="group.key">{{ group.items.length }}</span>
          </header>
          <div v-for="change in group.items" :key="change.id + group.key" class="change-row">
            <div class="cr-title">
              <span v-if="change.speakerName" class="speaker-dot" :style="{ background: colorFor(change.speakerName) }" />
              {{ change.title }}
              <span class="tag" :class="change.kind">{{ kindLabel(change.kind) }}</span>
            </div>
            <div v-if="change.details.length" class="cr-detail">
              <div v-for="(detail, i) in change.details" :key="i">{{ detail }}</div>
            </div>
          </div>
        </div>

        <div v-if="!groups.length" class="no-changes">
          没有检测到段落级改动（可能只改了讲者名或备注）。
        </div>

        <div v-if="diff.canContinue" class="verdict ok" style="padding: 11px 14px">
          <div class="icon" style="font-size: 13px">↺</div>
          <div>
            <p style="margin: 0">
              接收后排练不会中断：累计用时保留，当前段剩余时间按新时长重算，计时继续。
            </p>
          </div>
        </div>
        <div v-else class="verdict block" style="padding: 11px 14px">
          <div class="icon" style="font-size: 13px">↦</div>
          <div>
            <p style="margin: 0">
              当前段正文有改动，无法从段中续播。接收后排练停在改后版本的本段，建议重新起读，已用时间保留。
            </p>
          </div>
        </div>

        <button class="btn small ghost" style="align-self: flex-start" @click="showRaw = !showRaw">
          {{ showRaw ? '收起' : '查看' }}完整改动清单（{{ diff.changes.length }} 项）
        </button>
        <div v-if="showRaw" class="change-group">
          <div v-for="change in diff.changes" :key="change.id" class="change-row">
            <div class="cr-title">
              {{ change.title }}
              <span class="tag" :class="change.kind">{{ kindLabel(change.kind) }}</span>
              <span style="font-size: 11px; color: var(--text-faint)">
                {{ change.fields.join(' / ') }}
              </span>
            </div>
            <div class="cr-detail">{{ change.details.join('；') }}</div>
          </div>
        </div>
      </div>

      <div class="dialog-foot">
        <button class="btn" @click="emit('reject')">先不接收</button>
        <button class="btn primary" @click="emit('accept')">
          接收并{{ diff.canContinue ? '接着当前段' : '跳到建议段' }}
        </button>
      </div>
    </div>
  </div>
</template>
