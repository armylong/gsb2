<script setup lang="ts">
import { ref } from 'vue'
import ToastHost from './notify/ToastHost.vue'
import PageOrders from './pages/PageOrders.vue'
import PageSettings from './pages/PageSettings.vue'

const page = ref<'orders' | 'settings'>('orders')
</script>

<template>
  <div class="app">
    <header>
      <h1>操作提示组件演示</h1>
      <nav>
        <button :class="{ active: page === 'orders' }" @click="page = 'orders'">订单页</button>
        <button :class="{ active: page === 'settings' }" @click="page = 'settings'">
          设置页(含回放演示)
        </button>
      </nav>
    </header>
    <main>
      <PageOrders v-if="page === 'orders'" />
      <PageSettings v-else />
    </main>
    <ToastHost />
  </div>
</template>
