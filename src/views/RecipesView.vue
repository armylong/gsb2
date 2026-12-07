<script setup lang="ts">
import Glyph from '../components/Glyph.vue'
import { RECIPES } from '../data/recipes'
import { applyRecipe } from '../state/acceptance'

/** 验收剧本：每类示例一份可从头复现的状态组合 + 步骤 + 判据 + 指标来源。 */
function runRecipe(id: string) {
  const recipe = RECIPES.find((r) => r.id === id)
  if (recipe) applyRecipe(recipe.patch)
}
</script>

<template>
  <div class="view-scroll recipes-view">
    <div class="view-inner">
      <section class="view-hero">
        <span class="view-hero-icon" aria-hidden="true"><Glyph name="clipboard" :stroke-width="2.2" /></span>
        <div>
          <h2>验收剧本与可复现状态组合</h2>
          <p>
            每张剧本卡给出<strong>精确起点</strong>（开关值、标记集合、字段值、当前项、三个演练开关）、
            操作步骤、通过判据与指标来源。点击“应用起点并前往验收台”会把全页状态复位到该组合，
            随后按步骤操作即可从头复现。
          </p>
        </div>
      </section>

      <div class="recipe-grid">
        <article v-for="recipe in RECIPES" :key="recipe.id" class="recipe-card">
          <header class="recipe-head">
            <span class="recipe-category">{{ recipe.category }}</span>
            <h3>{{ recipe.title }}</h3>
            <p>{{ recipe.summary }}</p>
          </header>

          <div class="recipe-block">
            <h4><Glyph name="reset" :stroke-width="2.4" class="block-icon" /> 起点组合（可从头复现）</h4>
            <ul class="start-list">
              <li v-for="(line, i) in recipe.start" :key="i"><code>{{ line }}</code></li>
            </ul>
          </div>

          <div class="recipe-block">
            <h4><Glyph name="keyboard" :stroke-width="2.4" class="block-icon" /> 操作步骤</h4>
            <ol class="step-list">
              <li v-for="(step, i) in recipe.steps" :key="i">
                <span class="step-no" aria-hidden="true">{{ i + 1 }}</span>
                <span class="step-body">
                  {{ step.text }}
                  <span v-if="step.keys?.length" class="key-row">
                    <kbd v-for="k in step.keys" :key="k" class="kbd">{{ k }}</kbd>
                  </span>
                </span>
              </li>
            </ol>
          </div>

          <div class="recipe-block">
            <h4><Glyph name="eye" :stroke-width="2.4" class="block-icon" /> 通过判据（不依赖单一颜色）</h4>
            <ul class="cue-list">
              <li v-for="(cue, i) in recipe.cues" :key="i">
                <span class="cue-check" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                </span>
                <span>{{ cue }}</span>
              </li>
            </ul>
          </div>

          <div class="recipe-provenance">
            <Glyph name="code" :stroke-width="2.2" class="block-icon" />
            <p>{{ recipe.provenance }}</p>
          </div>

          <button type="button" class="btn btn--primary recipe-run" @click="runRecipe(recipe.id)">
            <Glyph name="play" :stroke-width="2.6" class="btn-icon" />
            应用起点并前往验收台
          </button>
        </article>
      </div>
    </div>
  </div>
</template>
