<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { useDrafts } from '../store/drafts'
import { navigateTo } from '../store/leaveGuard'

const drafts = useDrafts()
</script>

<template>
  <section class="page home-page">
    <nav class="breadcrumb" aria-label="面包屑">
      <span class="crumb-current">目录</span>
    </nav>
    <header class="page-head">
      <h2>草稿目录</h2>
      <p class="muted">
        点击卡片或“直达编辑区”进入草稿。也可以直接在地址栏访问
        <code>/drafts/a</code>、<code>/drafts/b</code>、<code>/drafts/c</code> 直达对应编辑区。
      </p>
    </header>

    <ul class="draft-cards">
      <li v-for="doc in drafts.list()" :key="doc.id" class="draft-card">
        <h3>{{ doc.title }}</h3>
        <p class="preview">{{ doc.saved }}</p>
        <div class="card-foot">
          <span class="muted small">
            最近保存：{{ new Date(doc.updatedAt).toLocaleTimeString('zh-CN', { hour12: false }) }}
          </span>
          <div class="card-actions">
            <RouterLink :to="`/drafts/${doc.id}`" custom v-slot="{ href }">
              <a
                :href="href"
                class="link-btn"
                @click.prevent="navigateTo(`/drafts/${doc.id}`, '目录卡片链接')"
              >
                打开
              </a>
            </RouterLink>
            <button
              type="button"
              class="btn btn-primary"
              @click="navigateTo(`/drafts/${doc.id}`, '目录“直达编辑区”按钮')"
            >
              直达编辑区
            </button>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>
