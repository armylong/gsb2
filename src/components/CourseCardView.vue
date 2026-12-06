<script setup lang="ts">
import { computed } from 'vue'
import type { CourseCard, ImageAsset, Issue } from '../types'
import { PURPOSE_LABEL } from '../types'
import { danglingName, fallbackFileName, resolveImageName } from '../lib/engine'

const props = defineProps<{
  card: CourseCard
  asset?: ImageAsset
  issues: Issue[]
  highlight: boolean
  index: number
  total: number
}>()

const emit = defineEmits<{
  edit: [id: string]
  move: [id: string, dir: -1 | 1]
  remove: [id: string]
}>()

const broken = computed(() => !props.asset || props.asset.forceBroken)
const effectiveAlt = computed(() => resolveImageName(props.card, props.asset).text)
const fileName = computed(() => (props.asset ? fallbackFileName(props.asset.src) : danglingName(props.card.assetId)))
const hasHardIssue = computed(() => props.issues.some((i) => i.kind === 'emptyName' || i.kind === 'doubleRead'))
const linkName = computed(
  () => props.card.linkText.trim() || effectiveAlt.value,
)
</script>

<template>
  <article
    class="course-card"
    :class="{
      highlight,
      'has-issue': issues.length > 0,
      warn: issues.length > 0 && !hasHardIssue,
    }"
    :data-card-id="card.id"
  >
    <div class="card-top">
      <h3>{{ index + 1 }}. {{ card.title }}</h3>
      <span class="purpose-tag">{{ PURPOSE_LABEL[card.purpose] }}</span>
      <div class="card-actions">
        <button class="icon-btn" :disabled="index === 0" title="上移（调整阅读顺序）"
          @click="emit('move', card.id, -1)">↑</button>
        <button class="icon-btn" :disabled="index === total - 1" title="下移（调整阅读顺序）"
          @click="emit('move', card.id, 1)">↓</button>
        <button class="icon-btn" title="编辑这张卡片" @click="emit('edit', card.id)">✎</button>
        <button class="icon-btn" title="删除卡片" @click="emit('remove', card.id)">✕</button>
      </div>
    </div>

    <div class="card-render">
      <!-- 独立说明图 -->
      <template v-if="card.purpose === 'informative'">
        <div class="imgbox">
          <img v-if="!broken" :src="asset!.src" :alt="effectiveAlt" />
          <div v-else class="broken-tip">
            ⚠ 图加载失败：{{ fileName }}<br />
            <span v-if="effectiveAlt === ''">且没有替代说明，只能听到文件名</span>
          </div>
        </div>
      </template>

      <!-- 带图注的图 -->
      <template v-else-if="card.purpose === 'captioned'">
        <figure style="margin: 0">
          <div class="imgbox">
            <template v-if="!broken">
              <!-- 有单独 alt：图会被朗读；否则 alt 为空，由图注承担信息 -->
              <img :src="asset!.src" :alt="card.localAlt.trim() ? effectiveAlt : ''" />
            </template>
            <div v-else class="broken-tip">⚠ 图加载失败：{{ fileName }}</div>
          </div>
          <figcaption v-if="card.captionVisible && card.caption.trim()">
            {{ card.caption }}
          </figcaption>
        </figure>
        <p v-if="!card.captionVisible || !card.caption.trim()" class="cap-line">
          （图注未进入阅读顺序：只在别处出现）
        </p>
      </template>

      <!-- 链接/按钮里的图 -->
      <template v-else-if="card.purpose === 'linked'">
        <a v-if="!card.asButton" class="mock-link" :href="card.href || '#'" @click.prevent>
          <img v-if="!broken" :src="asset!.src" :alt="linkName" />
          <span v-else>⚠ 图加载失败</span>
          <span v-if="linkName">{{ linkName }}</span>
          <span v-else class="empty-name-tag">（链接没有名字）</span>
        </a>
        <button v-else class="mock-button" type="button">
          <img v-if="!broken" :src="asset!.src" :alt="linkName" />
          <span v-else>⚠ 图加载失败</span>
          <span v-if="linkName">{{ linkName }}</span>
          <span v-else class="empty-name-tag">（按钮没有名字）</span>
        </button>
      </template>

      <!-- 纯装饰图 -->
      <template v-else>
        <div class="imgbox">
          <img v-if="!broken" :src="asset!.src" alt="" />
          <div v-else class="broken-tip">⚠ 图加载失败：{{ fileName }}</div>
        </div>
        <p class="cap-line">装饰图：alt 为空，朗读时整体跳过</p>
      </template>
    </div>

    <div v-if="issues.length" class="mini-badges">
      <span v-for="i in issues" :key="i.id" class="mini-badge"
        :class="i.kind === 'emptyName' || i.kind === 'doubleRead' ? 'bad' : 'warn'">
        {{ i.kind === 'emptyName' ? '空名称' : i.kind === 'doubleRead' ? '听两遍' : i.kind === 'dangling' ? '引用不存在' : '说明重复' }}
      </span>
    </div>
    <p v-if="card.note" class="card-note">{{ card.note }}</p>
  </article>
</template>
