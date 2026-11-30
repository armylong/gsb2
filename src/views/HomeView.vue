<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { THEMES } from '../data'
import { allSaved, getSaved } from '../offline/store'
import { publishVersion, publishedVersionOf } from '../offline/publish'
import { netState } from '../mock/network'
import SavePanel from '../components/SavePanel.vue'

const activeVersion = ref<Record<string, number>>({})

function currentTab(themeId: string) {
  return activeVersion.value[themeId] ?? publishedVersionOf(themeId)
}

function switchTab(themeId: string, v: number) {
  activeVersion.value[themeId] = v
}

function statusOf(themeId: string, version: number) {
  const saved = getSaved(themeId, version)
  if (!saved) return { kind: 'gray', text: '未保存' }
  return saved.complete
    ? { kind: 'ok', text: `离线就绪（${Object.keys(saved.assets).length} 图）` }
    : { kind: 'warn', text: `不完整（缺 ${saved.missing.length}）` }
}

const totalReady = computed(() => allSaved().filter((r) => r.complete).length)
</script>

<template>
  <section class="stack">
    <div class="card intro">
      <h2 style="margin-bottom: 4px">社团公用洗衣房 · 操作说明</h2>
      <p class="muted" style="margin: 0">
        所有资料保存在浏览器本地（IndexedDB）。先在在线时「保存到本机」，断网后仍可打开已保存的版本；没保存过的内容会明确提示缺什么。
        当前网络状态：<strong :class="netState.offline ? 'red' : 'green'">{{ netState.offline ? '离线' : '在线' }}</strong
        >，已就绪 {{ totalReady }} 份。
      </p>
    </div>

    <article v-for="theme in THEMES" :key="theme.id" class="card theme-card">
      <header class="theme-head">
        <div>
          <h3>{{ theme.machine }}</h3>
          <p class="muted" style="margin: 0">{{ theme.topic }} · {{ theme.summary }}</p>
        </div>
        <div class="row">
          <span class="badge info">当前发布：v{{ publishedVersionOf(theme.id) }}</span>
          <RouterLink class="button-link" :to="`/read/${theme.id}`">打开说明 →</RouterLink>
        </div>
      </header>

      <div class="row" style="margin: 12px 0 8px">
        <div class="switch">
          <button
            v-for="v in theme.versions"
            :key="v.version"
            :class="{ active: currentTab(theme.id) === v.version }"
            @click="switchTab(theme.id, v.version)"
          >
            v{{ v.version }}
            <span v-if="publishedVersionOf(theme.id) === v.version" class="pub-dot" title="当前发布版">●</span>
          </button>
        </div>
        <div class="row" style="gap: 6px">
          <span class="muted small">模拟发布：</span>
          <button
            v-for="v in theme.versions"
            :key="v.version"
            :disabled="publishedVersionOf(theme.id) === v.version"
            @click="publishVersion(theme.id, v.version)"
          >
            发布 v{{ v.version }}
          </button>
        </div>
      </div>

      <div v-for="v in theme.versions" v-show="currentTab(theme.id) === v.version" :key="v.version">
        <dl class="kv">
          <dt>发布日期</dt>
          <dd>{{ v.publishedAt }}</dd>
          <dt>更新说明</dt>
          <dd>{{ v.releaseNote }}</dd>
          <dt>内容规模</dt>
          <dd>{{ v.cards.length }} 张卡片 · {{ v.assets.length }} 张配图</dd>
          <dt>离线状态</dt>
          <dd><span class="badge" :class="statusOf(theme.id, v.version).kind">{{ statusOf(theme.id, v.version).text }}</span></dd>
        </dl>
        <SavePanel :version="v" />
      </div>
    </article>
  </section>
</template>

<style scoped>
.intro {
  background: linear-gradient(135deg, #eef4ff, #ffffff);
}

.theme-head {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.button-link {
  border: 1px solid var(--brand);
  color: var(--brand);
  border-radius: 8px;
  padding: 7px 14px;
  font-weight: 600;
}

.pub-dot {
  font-size: 8px;
  margin-left: 4px;
  vertical-align: middle;
}

.small {
  font-size: 12.5px;
}

.red {
  color: var(--red);
}

.green {
  color: var(--green);
}
</style>
