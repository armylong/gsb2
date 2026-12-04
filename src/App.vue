<script setup lang="ts">
import { ref } from 'vue'
import PlaygroundPanel from './components/PlaygroundPanel.vue'

const pa = ref<InstanceType<typeof PlaygroundPanel>>()
const pb = ref<InstanceType<typeof PlaygroundPanel>>()

function resetAll() {
  pa.value?.store.reset()
  pb.value?.store.reset()
}
</script>

<template>
  <header class="app-head">
    <h1>事件演练台</h1>
    <p>
      复现「点卡片里的收藏按钮，结果连卡片一起打开」：开关各层的处理办法，
      观察事件从外层到里层再回来的顺序，找出该在哪一层截断。
    </p>
    <button class="reset-all" @click="resetAll">↺ 恢复起始样例（两个示例一起）</button>
  </header>
  <main class="panels">
    <PlaygroundPanel ref="pa" name="示例 A" />
    <PlaygroundPanel ref="pb" name="示例 B（对照组）" />
  </main>
</template>
