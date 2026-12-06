<script setup lang="ts">
import { ref } from 'vue'
import ToolBar from './components/ToolBar.vue'
import UnitEditor from './components/UnitEditor.vue'
import RepeatPreview from './components/RepeatPreview.vue'
import ProofSheet from './components/ProofSheet.vue'
import ComparePanel from './components/ComparePanel.vue'

const tab = ref<'preview' | 'proof'>('preview')
</script>

<template>
  <div class="app">
    <header>
      <h1>重复花布 · 拼接小样</h1>
      <p>编一个单元，看它上下左右重复后的接缝；错位、翻面、裁切与两版对读都在本地完成。</p>
    </header>

    <ToolBar />

    <main class="layout">
      <section class="col col-left">
        <UnitEditor />
      </section>

      <section class="col col-mid">
        <div class="tabs">
          <button :class="{ active: tab === 'preview' }" @click="tab = 'preview'">重复预览</button>
          <button :class="{ active: tab === 'proof' }" @click="tab = 'proof'">打样纸</button>
        </div>
        <div class="stage">
          <RepeatPreview v-show="tab === 'preview'" />
          <ProofSheet v-show="tab === 'proof'" />
        </div>
      </section>

      <aside class="col col-right">
        <ComparePanel />
      </aside>
    </main>
  </div>
</template>

<style>
:root {
  font-family: 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif;
  color: #2f2a20;
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: #ece7db;
}
.app {
  max-width: 1500px;
  margin: 0 auto;
  padding: 14px 18px 28px;
}
header h1 {
  margin: 4px 0 2px;
  font-size: 20px;
}
header p {
  margin: 0 0 10px;
  font-size: 13px;
  color: #7a7264;
}
.layout {
  display: grid;
  grid-template-columns: 380px 1fr 330px;
  gap: 14px;
  margin-top: 12px;
}
.col {
  background: #fffdf7;
  border: 1px solid #e0dacd;
  border-radius: 8px;
  padding: 12px;
  min-width: 0;
}
.tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
.tabs button {
  flex: 1;
  padding: 6px;
  border: 1px solid #b9b0a0;
  background: #fff;
  border-radius: 6px;
  cursor: pointer;
}
.tabs button.active {
  background: #2e6da4;
  border-color: #2e6da4;
  color: #fff;
}
.stage {
  height: calc(100vh - 220px);
  min-height: 460px;
}
@media (max-width: 1180px) {
  .layout {
    grid-template-columns: 1fr;
  }
  .stage {
    height: 480px;
  }
}
</style>
