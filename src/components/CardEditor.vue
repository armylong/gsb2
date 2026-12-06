<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import type { CardPurpose, CourseCard, ImageAsset } from '../types'
import { PURPOSE_LABEL } from '../types'
import { affectedCards, fallbackFileName, resolveImageName } from '../lib/engine'

const props = defineProps<{
  card: CourseCard
  assets: ImageAsset[]
  cards: CourseCard[]
}>()

const emit = defineEmits<{
  close: []
  update: [id: string, patch: Partial<CourseCard>]
  remove: [id: string]
}>()

const form = reactive<CourseCard>({ ...props.card })

watch(
  () => props.card,
  (c) => Object.assign(form, c),
  { deep: true },
)

watch(form, (v) => emit('update', form.id, { ...v }), { deep: true })

const asset = computed(() => props.assets.find((a) => a.id === form.assetId))
const dangling = computed(() => !asset.value)
const effective = computed(() => resolveImageName(form, asset.value))
const usingShared = computed(() => form.localAlt.trim() === '' && !dangling.value)
const linkedCards = computed(() => affectedCards(form.assetId, props.cards).filter((c) => c.id !== form.id))
const purposes = Object.entries(PURPOSE_LABEL) as [CardPurpose, string][]
</script>

<template>
  <div class="drawer-mask" @click="emit('close')"></div>
  <aside class="drawer" role="dialog" aria-modal="true" :aria-label="`编辑卡片：${card.title}`">
    <div class="drawer-head">
      <h2 style="font-size: 15px">编辑卡片</h2>
      <span class="hint" style="color: var(--muted); font-size: 12px">改动实时生效并保存到本地</span>
      <button class="icon-btn" style="margin-left: auto" title="关闭" @click="emit('close')">✕</button>
    </div>

    <div class="drawer-body">
      <div class="field">
        <label for="f-title">卡片标题</label>
        <input id="f-title" v-model="form.title" type="text" />
      </div>

      <div class="field">
        <label for="f-purpose">使用目的</label>
        <select id="f-purpose" v-model="form.purpose">
          <option v-for="[value, label] in purposes" :key="value" :value="value">{{ label }}</option>
        </select>
      </div>

      <div class="field">
        <label for="f-asset">引用的图片素材</label>
        <select id="f-asset" v-model="form.assetId" :class="{ 'inline-warn': dangling }">
          <option v-for="a in assets" :key="a.id" :value="a.id">{{ a.name }}（{{ a.topic }}）</option>
          <option v-if="dangling" :value="form.assetId">{{ form.assetId }}（已不存在）</option>
        </select>
        <p v-if="dangling" class="inline-warn">
          ⚠ 引用不存在：原素材已被撤下。请重新选择素材，或保留该状态用于演示。
        </p>
        <div v-else style="margin-top: 8px" class="imgbox">
          <img v-if="!asset!.forceBroken" :src="asset!.src" :alt="effective.text" style="max-height: 110px" />
          <div v-else class="broken-tip">
            强制加载失败中：{{ fallbackFileName(asset!.src) }}
          </div>
        </div>
      </div>

      <!-- 说明 -->
      <div class="field" v-if="form.purpose !== 'decorative'">
        <label for="f-local">例外说明（留空则跟随素材共用说明）</label>
        <textarea id="f-local" v-model="form.localAlt"
          placeholder="给这张卡片单独写一份，不影响其他卡片"></textarea>
        <p class="fallback-hint">
          当前朗读：
          <template v-if="form.localAlt.trim()">
            用本卡片的例外说明（其他卡片不受影响）
          </template>
          <template v-else-if="!dangling">
            跟随共用说明「{{ asset!.sharedAlt }}」
          </template>
          <template v-else>无任何可用说明</template>
        </p>
        <div v-if="usingShared && linkedCards.length" class="affected-box">
          注意：此处留空时本卡片随素材共用说明变化。该素材的共用说明还被
          {{ linkedCards.length }} 张卡片跟随：
          <ul>
            <li v-for="c in linkedCards" :key="c.id">《{{ c.title }}》</li>
          </ul>
          想单独改这张？在上方填写例外说明即可。
        </div>
      </div>

      <!-- 图注 -->
      <template v-if="form.purpose === 'captioned'">
        <div class="field">
          <label for="f-caption">图注文字（figcaption）</label>
          <textarea id="f-caption" v-model="form.caption"></textarea>
        </div>
        <div class="field">
          <label class="check-line">
            <input type="checkbox" v-model="form.captionVisible" />
            图注进入阅读顺序（取消勾选 = 图注只在别处出现）
          </label>
          <p v-if="form.localAlt.trim() && form.captionVisible && form.localAlt.trim() === form.caption.trim()"
            class="inline-warn">
            ⚠ 图的说明与图注完全相同，会被读两遍。请把图改为装饰（清空例外说明）或改写其中一处。
          </p>
        </div>
      </template>

      <!-- 链接/按钮 -->
      <template v-if="form.purpose === 'linked'">
        <div class="field">
          <label class="check-line">
            <input type="checkbox" v-model="form.asButton" />
            以按钮（button）呈现，而非链接（a）
          </label>
        </div>
        <div class="field">
          <label for="f-link">链接/按钮的可访问名（留空则回落到图片说明）</label>
          <input id="f-link" v-model="form.linkText" type="text" />
          <p v-if="!form.linkText.trim() && !effective.text" class="inline-warn">
            ⚠ 链接名和图片说明都为空 —— 空名称问题
          </p>
        </div>
        <div class="field">
          <label for="f-href">链接目标（仅展示）</label>
          <input id="f-href" v-model="form.href" type="text" placeholder="/resources/..." />
        </div>
      </template>

      <div class="field">
        <label for="f-note">教学备注（不参与朗读）</label>
        <textarea id="f-note" v-model="form.note"></textarea>
      </div>
    </div>

    <div class="drawer-foot">
      <button class="btn ghost-danger" @click="emit('remove', form.id)">删除这张卡片</button>
      <button class="btn primary" @click="emit('close')">完成</button>
    </div>
  </aside>
</template>
