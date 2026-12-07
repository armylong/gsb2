<script setup lang="ts">
import { computed } from 'vue'
import Glyph from '../Glyph.vue'
import StateReadout from '../StateReadout.vue'
import { useInteraction } from '../../composables/useInteraction'
import { acceptance } from '../../state/acceptance'
import { LESSONS } from '../../data/course'

/** 示例 04：带当前项的短清单 —— 点击切换 currentLessonId，两栏共享。 */
const { root, focused, hovered, handlers } = useInteraction()

const current = computed(() => LESSONS.find((l) => l.id === acceptance.currentLessonId) ?? LESSONS[1])

function select(id: string, locked?: boolean) {
  if (locked) return
  acceptance.currentLessonId = id
}
</script>

<template>
  <section class="example-card" data-example="current-list" aria-labelledby="ex-list-title">
    <header class="example-head">
      <span class="example-index" aria-hidden="true">04</span>
      <div>
        <h2 id="ex-list-title">章节短清单（有当前项）</h2>
        <p>
          点击任意可学章节切换当前项。当前项同时有<strong>左侧竖条、底色、“当前”文字标签、播放图形与
          aria-current</strong>；最后一节为锁定探针。
        </p>
      </div>
    </header>

    <div ref="root" class="list-block" v-bind="handlers">
      <ol class="lesson-list" aria-label="课程章节列表">
        <li v-for="lesson in LESSONS" :key="lesson.id">
          <button
            type="button"
            class="lesson-item"
            :class="{
              'is-current': lesson.id === acceptance.currentLessonId,
              'is-locked': lesson.locked,
            }"
            :disabled="lesson.locked"
            :aria-current="lesson.id === acceptance.currentLessonId ? 'true' : undefined"
            :data-probe="lesson.id === acceptance.currentLessonId ? 'list-current' : 'list-item'"
            :data-focus-key="`lesson-${lesson.id}`"
            @click="select(lesson.id, lesson.locked)"
          >
            <span class="lesson-index" aria-hidden="true">{{ String(lesson.index).padStart(2, '0') }}</span>
            <span class="lesson-main">
              <span class="lesson-title">{{ lesson.title }}</span>
              <span class="lesson-meta">{{ lesson.meta }} · {{ lesson.duration }}</span>
            </span>
            <span v-if="lesson.id === acceptance.currentLessonId" class="current-tag">
              <Glyph name="play" :stroke-width="2.6" class="current-glyph" />
              当前
            </span>
            <span v-else-if="lesson.locked" class="locked-tag">
              <Glyph name="lock" :stroke-width="2.4" class="locked-glyph" />
              未解锁
            </span>
            <Glyph v-else name="chevron-right" :stroke-width="2.4" class="lesson-chevron" />
            <span class="current-bar" data-probe="current-bar" aria-hidden="true"></span>
          </button>
        </li>
      </ol>

      <p class="current-summary" aria-live="polite">
        当前播放：第 {{ current.index }} 节《{{ current.title }}》
      </p>

      <StateReadout
        :value-text="`第 ${current.index} 节`"
        :value-active="true"
        :focused="focused"
        :hovered="hovered"
      />
    </div>

    <p class="example-footnote">
      键盘：Tab 遍历章节，Enter / Space 选择；锁定项 disabled 且不可选。
    </p>
  </section>
</template>
