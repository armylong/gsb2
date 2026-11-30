<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import type { AssetRef } from '../types'
import { blobs } from '../offline/db'
import { netState, OfflineError, FileMissingError, fetchAsset } from '../mock/network'

const props = defineProps<{
  asset: AssetRef
  /** 当前阅读版本是否来自已保存记录（决定离线时的提示口径） */
  offlineSaved: boolean
}>()

const url = ref<string | null>(null)
const state = ref<'loading' | 'ok' | 'missing' | 'offline'>('loading')
const reason = ref('')
let objectUrl: string | null = null

function revoke() {
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = null
}

async function resolve() {
  revoke()
  state.value = 'loading'
  reason.value = ''

  // 1) 永远先看本地，已保存过（或别的主题存过的共用图）就不发网络请求
  const cached = await blobs.get(props.asset.id)
  if (cached) {
    objectUrl = URL.createObjectURL(cached)
    url.value = objectUrl
    state.value = 'ok'
    return
  }

  // 2) 本地没有：在线时尝试现取（在线阅读模式），失败则给出明确原因
  if (netState.offline) {
    state.value = props.offlineSaved ? 'missing' : 'offline'
    reason.value = props.offlineSaved
      ? '该配图未包含在已保存资料中'
      : '当前离线，且本地没有缓存过这张图'
    url.value = null
    return
  }

  try {
    const blob = await fetchAsset(props.asset.id)
    await blobs.put(props.asset.id, blob) // 顺手回写，之后离线也能看
    objectUrl = URL.createObjectURL(blob)
    url.value = objectUrl
    state.value = 'ok'
  } catch (err) {
    if (err instanceof FileMissingError) {
      state.value = 'missing'
      reason.value = '服务器上缺少该文件'
    } else if (err instanceof OfflineError) {
      state.value = 'offline'
      reason.value = '请求过程中网络断开'
    } else {
      state.value = 'missing'
      reason.value = '图片加载失败'
    }
    url.value = null
  }
}

watch(() => props.asset.id, resolve, { immediate: true })
onBeforeUnmount(revoke)
</script>

<template>
  <figure class="fig">
    <img v-if="state === 'ok' && url" :src="url" :alt="asset.label" />
    <div v-else class="placeholder" :class="state">
      <template v-if="state === 'loading'">配图加载中…</template>
      <template v-else>
        <strong>🖼️ 无法显示配图：{{ asset.label }}</strong>
        <span class="mono">{{ asset.id }} · {{ reason || '文件缺失' }}</span>
      </template>
    </div>
    <figcaption>{{ asset.label }}<span class="mono fid">（{{ asset.id }}）</span></figcaption>
  </figure>
</template>

<style scoped>
.fig {
  margin: 10px 0 4px;
}

img {
  max-width: 100%;
  border-radius: 10px;
  border: 1px solid var(--line);
  display: block;
}

.placeholder {
  border: 1px dashed var(--line);
  border-radius: 10px;
  padding: 26px 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--gray-soft);
}

.placeholder.missing {
  border-color: var(--amber);
  background: var(--amber-soft);
}

.placeholder.offline {
  border-color: var(--red);
  background: var(--red-soft);
}

.fid {
  color: var(--muted);
  margin-left: 6px;
}

figcaption {
  font-size: 13px;
  color: var(--muted);
  margin-top: 4px;
}
</style>
