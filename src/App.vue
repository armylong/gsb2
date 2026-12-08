<script setup>
import { computed, onMounted, ref } from 'vue'
import { messages } from './i18n'
import { applyLocale } from './fonts'
import NoticeCard from './components/NoticeCard.vue'

const locale = ref(document.documentElement.dataset.locale || 'en')
const t = computed(() => messages[locale.value])

async function setLocale(next) {
  if (next === locale.value) return
  // 文本立即切换：正文用系统字体，慢网下也立即可读；
  // 标题字体和语言专属样式由 applyLocale 异步落地（带竞态防护）。
  locale.value = next
  await applyLocale(next)
}

function toggle() {
  setLocale(locale.value === 'en' ? 'zh' : 'en')
}

onMounted(() => {
  // ?lang=zh 直接进入时，补取中文样式
  applyLocale(locale.value)
  // 暴露给测量脚本，用真实 Chrome 驱动语言切换
  window.__switchLocale = setLocale
})
</script>

<template>
  <main class="page">
    <header class="topbar">
      <span class="brand">City Public Library · 市公共图书馆</span>
      <button type="button" class="lang-toggle" data-metric="lang-toggle" @click="toggle">
        {{ t.langSwitch }}
      </button>
    </header>
    <NoticeCard :t="t" :locale="locale" />
  </main>
</template>
