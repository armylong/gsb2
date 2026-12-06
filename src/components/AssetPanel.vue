<script setup lang="ts">
import { computed } from 'vue'
import type { CourseCard, ImageAsset } from '../types'
import { affectedCards } from '../lib/engine'

const props = defineProps<{
  assets: ImageAsset[]
  cards: CourseCard[]
}>()

const emit = defineEmits<{
  updateAsset: [id: string, patch: Partial<ImageAsset>]
  removeAsset: [id: string]
  editCard: [id: string]
}>()

function followers(assetId: string): CourseCard[] {
  return affectedCards(assetId, props.cards)
}

const totalFollowers = computed(() =>
  props.assets.map((a) => ({ id: a.id, n: followers(a.id).length })),
)
</script>

<template>
  <div class="page">
    <div class="panel" style="margin-bottom: 14px">
      <div class="panel-body" style="font-size: 13px; color: var(--muted)">
        素材库管理虚构知识图。<b style="color: var(--ink)">共用说明</b>会被所有“没有写例外说明”的卡片跟随；
        修改前可先看下方的影响卡片清单。删除素材后，仍引用它的卡片会进入「引用不存在」状态。
        共 {{ assets.length }} 个素材，被跟随 {{ totalFollowers.reduce((s, x) => s + x.n, 0) }} 次。
      </div>
    </div>

    <div class="asset-grid">
      <section v-for="a in assets" :key="a.id" class="asset-card">
        <div class="imgbox">
          <img v-if="!a.forceBroken" :src="a.src" :alt="a.sharedAlt" style="max-height: 100px" />
          <div v-else class="broken-tip">
            ⚠ 已强制按加载失败处理<br />
            <span style="font-size: 11px">{{ a.src }}</span>
          </div>
        </div>

        <div class="field">
          <label>素材名称</label>
          <input type="text" :value="a.name" @input="emit('updateAsset', a.id, { name: ($event.target as HTMLInputElement).value })" />
        </div>

        <div class="field">
          <label>共用说明（alt）</label>
          <textarea :value="a.sharedAlt"
            @input="emit('updateAsset', a.id, { sharedAlt: ($event.target as HTMLTextAreaElement).value })"></textarea>
        </div>

        <div class="affected-box">
          改这份共用说明，以下 {{ followers(a.id).length }} 张卡片会跟着变化：
          <ul v-if="followers(a.id).length">
            <li v-for="c in followers(a.id)" :key="c.id">
              《{{ c.title }}》
              <button class="icon-btn" style="width: 24px; height: 24px; margin-left: 4px"
                title="给这张卡片写例外说明" @click="emit('editCard', c.id)">✎</button>
            </li>
          </ul>
          <span v-else>（当前没有卡片跟随：要么没被引用，要么都写了例外说明）</span>
        </div>

        <div class="field">
          <label class="check-line">
            <input type="checkbox" :checked="a.forceBroken"
              @change="emit('updateAsset', a.id, { forceBroken: ($event.target as HTMLInputElement).checked })" />
            强制按“图加载失败”处理（演示图没加载时能听到什么）
          </label>
        </div>

        <button class="btn ghost-danger" style="width: 100%" @click="emit('removeAsset', a.id)">
          撤下这个素材（保留卡片以演示引用不存在）
        </button>
      </section>
    </div>
  </div>
</template>
