<script setup lang="ts">
import { ref } from 'vue'
import { WORD_CLIPS, WORD_IDS } from '../audio/library'
import { audition } from '../audio/manager'
import { useListKeyboard } from '../composables/useListKeyboard'
import KeyboardHints from '../components/KeyboardHints.vue'
import ActiveClipBar from '../components/ActiveClipBar.vue'
import AuditionButton from '../components/AuditionButton.vue'
import AuditionPlayer from '../components/AuditionPlayer.vue'

const expandedId = ref<string | null>(null)

function toggle(id: string): void {
  expandedId.value = expandedId.value === id ? null : id
}

useListKeyboard({ getIds: () => WORD_IDS })
</script>

<template>
  <div class="page words-page">
    <header class="page-head">
      <p class="eyebrow">Course Page 1 · 词语读音</p>
      <h1>词语课：点一个词，听它的读音</h1>
      <p class="page-sub">
        七条词语同屏排列，任意时刻只有你选中的一条会出声。
        其中「早晨」「图书馆」的样音准备得较慢，「尴尬」的样音按假时间表读不出——
        可以连点几条观察竞态，也可以展开词条在说明区使用第二个播放器。
      </p>
      <KeyboardHints />
    </header>

    <section class="race-note card" aria-label="竞态演示说明">
      <div class="race-note__text">
        <strong>竞态自测：</strong>
        依次点击 <b>早晨</b>（1.8s 才备好）→ <b>图书馆</b>（3.2s）→ <b>美味</b>（0.4s）。
        你会听到「美味」先响；前两条晚准备好时只更新为「已就绪」，<em>不会突然响起</em>。
      </div>
      <button type="button" class="btn btn--primary" @click="audition.runRaceDemo()">
        自动连点三条演示
      </button>
    </section>

    <ActiveClipBar source="words" />

    <ol class="word-list" aria-label="词语列表">
      <li v-for="w in WORD_CLIPS" :key="w.id">
        <article
          class="word-card card"
          :class="{
            'is-open': expandedId === w.id,
            'is-active': audition.state.activeId === w.id,
            'has-error': audition.runtime(w.id).status === 'error'
          }"
        >
          <div class="word-row">
            <button
              type="button"
              class="word-main"
              :aria-expanded="expandedId === w.id"
              :aria-controls="`word-detail-${w.id}`"
              @click="toggle(w.id)"
            >
              <span class="word-hanzi">{{ w.text }}</span>
              <span class="word-meta">
                <span class="word-pinyin">{{ w.pinyin }}</span>
                <span class="word-gloss">{{ w.note?.split('。')[0] }}。</span>
              </span>
              <span class="expand-hint">{{ expandedId === w.id ? '收起说明' : '展开说明' }}</span>
            </button>

            <AuditionButton :id="w.id" size="lg" />

            <button
              type="button"
              class="expand-toggle"
              :aria-label="`${expandedId === w.id ? '收起' : '展开'}词语「${w.text}」的说明与播放器`"
              :aria-expanded="expandedId === w.id"
              @click="toggle(w.id)"
            >
              <svg class="chevron" :class="{ 'is-rotated': expandedId === w.id }" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>

          <div v-if="expandedId === w.id" :id="`word-detail-${w.id}`" class="word-detail">
            <p class="word-note">{{ w.note }}</p>
            <AuditionPlayer :id="w.id" />
          </div>
        </article>
      </li>
    </ol>
  </div>
</template>
