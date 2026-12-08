<script setup>
defineProps({
  t: { type: Object, required: true },
  locale: { type: String, required: true },
})
</script>

<template>
  <article class="notice-card" :lang="locale" data-notice>
    <h1 class="notice-title" data-metric="notice-title">{{ t.title }}</h1>
    <p class="notice-time" data-metric="notice-time">
      {{ t.publishedLabel }}: {{ t.publishedAt }}
    </p>
    <p class="notice-body" data-metric="notice-body">{{ t.body }}</p>
    <a class="notice-cta" :href="t.ctaHref" data-metric="notice-cta">{{ t.cta }}</a>
  </article>
</template>
