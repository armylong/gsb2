<script setup lang="ts">
import { computed } from 'vue'
import Glyph from '../Glyph.vue'
import StateReadout from '../StateReadout.vue'
import { useInteraction } from '../../composables/useInteraction'
import { acceptance } from '../../state/acceptance'

/** 示例 03：带警告的字段 —— 时长越界给警告（不阻断），警告有图形 + 文字。 */
const { root, focused, hovered, handlers } = useInteraction()

type Warning = { text: string } | null

const warning = computed<Warning>(() => {
  const raw = acceptance.duration.trim()
  if (!raw) return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return { text: `“${raw}”不是有效数字，请输入分钟数（例如 45）。` }
  if (n > 120) return { text: `当前 ${n} 分钟，超过 120 分钟建议上限，建议拆成多节短课。` }
  if (n < 15) return { text: `当前 ${n} 分钟，短于 15 分钟，可能不足以覆盖一个完整知识点。` }
  return null
})

function fill(value: string) {
  acceptance.duration = value
}
</script>

<template>
  <section class="example-card" data-example="warning-field" aria-labelledby="ex-warning-title">
    <header class="example-head">
      <span class="example-index" aria-hidden="true">03</span>
      <div>
        <h2 id="ex-warning-title">带警告的字段</h2>
        <p>
          课程总时长超过建议区间时出现<strong>警告</strong>（仍可提交）。警告同时使用琥珀色、三角图形与文字说明；
          焦点环与警告边框是两层独立轮廓。
        </p>
      </div>
    </header>

    <div ref="root" class="field-block" v-bind="handlers">
      <div class="field">
        <label for="duration-input" class="field-label">
          课程总时长（分钟）<span class="field-required" aria-hidden="true">*</span>
        </label>
        <div class="input-wrap" :class="{ 'has-warning': !!warning }">
          <Glyph name="gauge" class="input-leading-glyph" />
          <input
            id="duration-input"
            class="text-input"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            placeholder="例如 90"
            v-model="acceptance.duration"
            :aria-describedby="warning ? 'duration-warning duration-hint' : 'duration-hint'"
            :data-probe="'warning-input'"
            data-focus-key="warning-input"
          />
        </div>
        <p id="duration-hint" class="field-hint">建议单节 15–120 分钟；越界只会提醒，不会清空或阻止输入。</p>

        <div
          v-if="warning"
          id="duration-warning"
          class="warning-box"
          role="status"
          aria-live="polite"
          :data-probe="'warning-message'"
        >
          <Glyph name="alert" class="warning-glyph" />
          <div class="warning-content">
            <strong class="warning-title">时长警告</strong>
            <p class="warning-text">{{ warning.text }}</p>
          </div>
        </div>

        <div class="field-actions">
          <button type="button" class="btn btn--soft" @click="fill('150')">填入 150（触发警告）</button>
          <button type="button" class="btn btn--soft" @click="fill('45')">填入 45（正常）</button>
          <button type="button" class="btn btn--ghost" @click="fill('')">清空</button>
        </div>
      </div>

      <StateReadout
        :value-text="warning ? '警告' : '正常'"
        :value-active="!warning"
        :focused="focused"
        :hovered="hovered"
      />
    </div>
  </section>
</template>
