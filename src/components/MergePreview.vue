<script setup lang="ts">
import { computed, ref } from 'vue';
import type { MergedPackage } from '../core/types';

const props = defineProps<{
  merged: MergedPackage;
  /** live:确认前的浏览器预览;viewer:导出再读入的合并包 */
  mode: 'live' | 'viewer';
}>();

const activeId = ref<string>(props.merged.cards[0]?.id ?? '');
const activeCard = computed(() => props.merged.cards.find((c) => c.id === activeId.value));
const fileMap = computed(() => new Map(props.merged.files.map((f) => [f.path, f.content])));

function resolveDisplay(target: string): { id: string; exists: boolean } {
  const r = props.merged.jumpResolutions.find(
    (j) => j.fromCard === activeId.value && j.targetId === target,
  );
  const id = r?.resolvedId ?? target;
  return { id, exists: props.merged.cards.some((c) => c.id === id) };
}

function go(target: string): void {
  const { id, exists } = resolveDisplay(target);
  if (exists) activeId.value = id;
}
</script>

<template>
  <div class="preview">
    <aside class="preview__nav panel">
      <h3 class="panel__title">合并后的卡片 ({{ merged.cards.length }})</h3>
      <button
        v-for="card in merged.cards"
        :key="card.id"
        type="button"
        class="nav-item"
        :class="{ active: card.id === activeId }"
        @click="activeId = card.id"
      >
        <code>{{ card.id }}</code>
        <span>{{ card.title }}</span>
        <small>{{ merged.cardOrigins[card.id] ?? '' }}</small>
      </button>
    </aside>

    <main class="preview__main">
      <article v-if="activeCard" class="panel card-view">
        <header class="card-view__head">
          <div>
            <h3>{{ activeCard.title }}</h3>
            <code class="card-view__id">{{ activeCard.id }}</code>
            <span class="badge badge--muted">{{ merged.cardOrigins[activeCard.id] ?? '来源未知' }}</span>
          </div>
          <img v-if="activeCard.cover && fileMap.get(activeCard.cover)" :src="fileMap.get(activeCard.cover)" class="card-view__cover" alt="头图" />
          <div v-else-if="activeCard.cover" class="card-view__cover card-view__cover--broken">
            缺图:{{ activeCard.cover }}
          </div>
        </header>

        <ol class="steps">
          <li v-for="(step, i) in activeCard.steps" :key="i" class="step">
            <div class="step__text">
              <strong>第 {{ i + 1 }} 步 · {{ step.title }}</strong>
              <p>{{ step.text }}</p>
            </div>
            <div class="step__media">
              <img v-if="step.image && fileMap.get(step.image)" :src="fileMap.get(step.image)" :alt="step.title" />
              <div v-else-if="step.image" class="broken-img">缺附件:{{ step.image }}</div>
            </div>
          </li>
        </ol>

        <footer v-if="activeCard.jumps.length" class="card-view__jumps">
          <span class="ref-kind ref-kind--jump">跳转</span>
          <button
            v-for="target in activeCard.jumps"
            :key="target"
            type="button"
            class="jump-btn"
            :class="{ 'jump-btn--broken': !resolveDisplay(target).exists }"
            @click="go(target)"
          >
            → {{ resolveDisplay(target).id }}
            <small v-if="!resolveDisplay(target).exists">(目标缺失)</small>
          </button>
        </footer>
      </article>

      <section class="panel">
        <h3 class="panel__title">
          {{ mode === 'viewer' ? '合并包中记录的保留决定' : '当前保留决定说明(随选择实时变化)' }}
        </h3>
        <ul class="report">
          <li v-for="(entry, i) in merged.report" :key="i" :class="`report--${entry.level}`">
            <span class="report__dot" />{{ entry.text }}
          </li>
        </ul>
        <p class="panel__foot">
          附件 {{ merged.files.length }} 个(按内容哈希去重);跳转落点共 {{ merged.jumpResolutions.length }} 处,
          已写入合并包,再次读入时仍按这里选定的卡片跳转。
        </p>
      </section>
    </main>
  </div>
</template>
