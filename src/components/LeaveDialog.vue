<script setup lang="ts">
import { computed } from 'vue'
import { useLeaveGuard, getActiveEditor } from '../store/leaveGuard'

const guard = useLeaveGuard()

const visible = computed(() => guard.state.pending !== null)
const editor = computed(() => getActiveEditor())

const kindText = computed(() => {
  const nav = guard.state.pending
  if (!nav) return ''
  if (nav.kind === 'pop') {
    return `浏览器${nav.delta < 0 ? '后退' : '前进'} ${Math.abs(nav.delta)} 步`
  }
  return '页内链接 / 面包屑跳转'
})
</script>

<template>
  <div v-if="visible" class="dialog-mask" role="dialog" aria-modal="true" aria-label="草稿离开确认">
    <div class="dialog">
      <header class="dialog-head">
        <h3>
          <template v-if="guard.state.status === 'saving'">正在保存，离开尚未落实</template>
          <template v-else-if="guard.state.status === 'saveFailed'">保存失败，请核对后再决定</template>
          <template v-else>这篇草稿有未保存的改动</template>
        </h3>
      </header>

      <div class="dialog-target">
        <p class="target-line">
          将要去：<strong>{{ guard.state.pending?.label }}</strong>
        </p>
        <p class="muted small">
          入口：{{ guard.state.pending?.source }} · 类型：{{ kindText }} ·
          意图 token：{{ guard.state.pending?.token }}<template
            v-if="guard.state.pending?.saveToken !== null && guard.state.pending?.saveToken !== undefined"
          >
            · 保存令牌：{{ guard.state.pending.saveToken }}</template
          >
        </p>
        <p v-if="guard.state.status === 'saving'" class="muted small">
          保存完成前仍可继续点击页面里的其他去处，目标会实时改写到这里，最终只落实一次离开。
        </p>
      </div>

      <div v-if="guard.state.status === 'saving'" class="saving-row">
        <span class="spinner" aria-hidden="true"></span>
        <span>假保存进行中（当前模式：{{ guard.state.saveMode }}）…</span>
      </div>

      <div v-if="guard.state.status === 'saveFailed'" class="fail-block">
        <p class="error-text">失败原因：{{ guard.state.saveError }}</p>
        <div class="compare-grid">
          <div>
            <p class="compare-label">已保存原稿（未被改动）</p>
            <pre class="compare-box">{{ editor?.getSaved() }}</pre>
          </div>
          <div>
            <p class="compare-label">当前编辑内容（仍保留）</p>
            <pre class="compare-box">{{ editor?.getValue() }}</pre>
          </div>
        </div>
      </div>

      <footer class="dialog-actions">
        <template v-if="guard.state.status === 'asking'">
          <button type="button" class="btn btn-primary" @click="guard.saveAndLeave()">
            保存后离开
          </button>
          <button type="button" class="btn btn-danger" @click="guard.discardAndLeave()">
            丢弃并离开
          </button>
          <button type="button" class="btn" @click="guard.stay()">留下，继续写</button>
        </template>
        <template v-else-if="guard.state.status === 'saving'">
          <button type="button" class="btn btn-primary" disabled>保存中…</button>
          <button type="button" class="btn btn-danger" disabled>保存完成前不可丢弃</button>
          <button type="button" class="btn" disabled>保存完成前不可留下</button>
        </template>
        <template v-else>
          <button type="button" class="btn btn-primary" @click="guard.retrySaveAndLeave()">
            重试保存并离开
          </button>
          <button type="button" class="btn btn-danger" @click="guard.discardAndLeave()">
            丢弃并离开
          </button>
          <button type="button" class="btn" @click="guard.stay()">留下，继续写</button>
        </template>
      </footer>
    </div>
  </div>
</template>
