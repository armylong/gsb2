<script setup lang="ts">
import { computed } from 'vue'
import type { GuideVersion } from '../types'
import { getSaved, saveForOffline, syncProgress } from '../offline/store'
import { netState } from '../mock/network'
import { ASSET_REGISTRY } from '../data'

const props = defineProps<{ version: GuideVersion }>()

const p = syncProgress()
const isThisRunning = computed(
  () => p.running && p.themeId === props.version.themeId && p.version === props.version.version,
)
const percent = computed(() => (p.total ? Math.round((p.completed / p.total) * 100) : 0))
const saved = computed(() => getSaved(props.version.themeId, props.version.version))
const lastError = computed(() => (saved.value && !saved.value.complete ? saved.value.missing : []))

async function save() {
  try {
    await saveForOffline(props.version.themeId, props.version.version)
  } catch {
    /* 错误文案已在 progress.error 中展示 */
  }
}

function assetLabel(id: string) {
  return ASSET_REGISTRY[id]?.label ?? id
}
</script>

<template>
  <div class="save-panel">
    <div class="row between">
      <div v-if="saved" class="stack tight">
        <span v-if="saved.complete" class="badge ok">✓ 已可离线完整阅读</span>
        <span v-else class="badge warn">⚠ 离线资料不完整</span>
        <span class="muted small">
          已存 {{ Object.keys(saved.assets).length }}/{{ version.assets.length }} 张配图 ·
          更新于 {{ new Date(saved.savedAt).toLocaleTimeString() }}
        </span>
      </div>
      <div v-else>
        <span class="badge gray">尚未保存到本机</span>
      </div>
      <button class="primary" :disabled="isThisRunning || p.running || netState.offline" @click="save">
        {{ saved ? (saved.complete ? '重新检查 / 保存' : '补齐重试（已收到的不会重下）') : '保存到本机，供离线阅读' }}
      </button>
    </div>

    <p v-if="netState.offline" class="muted small">当前为离线模式，不能发起新的保存；已保存的内容不受影响。</p>

    <div v-if="isThisRunning" class="stack tight" style="margin-top: 10px">
      <div class="progress"><span :style="{ width: percent + '%' }" /></div>
      <div class="muted small">
        进度 {{ p.completed }}/{{ p.total }}（新下载 {{ p.downloaded }} · 本地命中 {{ p.cacheHits }}）
        <template v-if="p.currentId">· 正在处理：{{ assetLabel(p.currentId) }}</template>
      </div>
    </div>

    <div v-if="lastError.length" class="missing-box">
      <strong>保存未完成，缺失 / 失败的文件：</strong>
      <ul>
        <li v-for="m in lastError" :key="m.id">
          <span class="mono">{{ m.id }}</span> — {{ m.reason }}
        </li>
      </ul>
      <span class="muted small">旧版本记录保持不变；在演示台把缺失文件「恢复」后点上方按钮即可补齐。</span>
    </div>
  </div>
</template>

<style scoped>
.save-panel {
  border-top: 1px solid var(--line);
  padding-top: 12px;
  margin-top: 12px;
}

.row.between {
  justify-content: space-between;
}

.tight {
  gap: 4px;
}

.small {
  font-size: 12.5px;
}

.missing-box {
  margin-top: 10px;
  border: 1px solid var(--amber);
  background: var(--amber-soft);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 13.5px;
}

.missing-box ul {
  margin: 6px 0;
  padding-left: 18px;
}
</style>
