<script setup lang="ts">
import AppHeader from './components/AppHeader.vue'
import WorkbenchView from './views/WorkbenchView.vue'
import RecipesView from './views/RecipesView.vue'
import SourceView from './views/SourceView.vue'
import { acceptance } from './state/acceptance'
</script>

<template>
  <div
    class="app-shell"
    :class="{
      'drill-collision': acceptance.drills.collision,
      'drill-no-icon-fill': acceptance.drills.iconFillOff,
      'drill-system-borders': acceptance.drills.systemBorders,
    }"
  >
    <AppHeader />
    <main class="app-main">
      <!-- 三个视图常驻、用 hidden 切换：工作台两栏的 DOM 与滚动/焦点状态不被导航销毁 -->
      <WorkbenchView v-show="acceptance.view === 'workbench'" />
      <RecipesView v-show="acceptance.view === 'recipes'" />
      <SourceView v-show="acceptance.view === 'source'" />
    </main>
  </div>
</template>
