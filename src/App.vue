<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from './store'
import EditView from './views/EditView.vue'
import PreviewView from './views/PreviewView.vue'

const store = useStore()
const view = computed(() => store.state.view)
</script>

<template>
  <div class="app-shell">
    <nav class="top-nav">
      <h1>培训选择题编写器</h1>
      <div class="nav-switch">
        <button type="button" :class="{ active: view === 'edit' }" @click="store.setView('edit')">
          ✎ 编辑
        </button>
        <button type="button" :class="{ active: view === 'preview' }" @click="store.setView('preview')">
          ▶ 预览试答
        </button>
      </div>
      <span v-if="store.diagnostics.value.length" class="nav-warning">
        ⚠ {{ store.diagnostics.value.length }} 条诊断
      </span>
    </nav>

    <main class="content">
      <KeepAlive>
        <EditView v-if="view === 'edit'" key="edit" />
        <PreviewView v-else key="preview" />
      </KeepAlive>
    </main>

    <footer class="footer">
      数据保存在浏览器 localStorage（本地），可随时导出 JSON 备份。
    </footer>
  </div>
</template>
