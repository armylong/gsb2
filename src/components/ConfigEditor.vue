<script setup lang="ts">
import { LAYER_LABEL, LAYER_ORDER, type PanelStore } from '../panelStore'

defineProps<{ store: PanelStore }>()

const toggles = [
  { key: 'capture', label: '先收到后处理（捕获）' },
  { key: 'once', label: '只收一次' },
  { key: 'stop', label: '阻止继续传递' },
  { key: 'prevent', label: '阻止默认动作' },
] as const
</script>

<template>
  <div class="config">
    <div class="config-head">
      <h3>各层处理办法</h3>
      <button
        class="lock"
        :class="{ on: store.state.locked }"
        @click="store.state.locked = !store.state.locked"
      >
        {{ store.state.locked ? '🔒 已定住（点我解锁）' : '🔓 定住这组配置' }}
      </button>
    </div>
    <table>
      <thead>
        <tr>
          <th>层</th>
          <th v-for="t in toggles" :key="t.key">{{ t.label }}</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="l in LAYER_ORDER" :key="l">
          <td>
            {{ LAYER_LABEL[l] }}
            <small v-if="l === 'shell'">（仅组件卡片）</small>
          </td>
          <td v-for="t in toggles" :key="t.key">
            <input
              type="checkbox"
              v-model="store.configs[l][t.key]"
              :disabled="store.state.locked"
            />
          </td>
          <td>
            <span
              v-if="store.state.consumedEver.some((k) => k.startsWith(l + '@'))"
              class="consumed"
              >只收一次曾消耗</span
            >
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
