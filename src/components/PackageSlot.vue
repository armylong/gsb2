<script setup lang="ts">
import { computed } from 'vue';
import type { LoadedSide } from '../core/types';
import { shortHash } from '../core/canonical';

const props = defineProps<{
  side: 'A' | 'B';
  label: string;
  loaded: LoadedSide | null;
  error: string;
}>();

const emit = defineEmits<{
  (e: 'load-sample'): void;
  (e: 'load-file', file: File): void;
  (e: 'unload'): void;
}>();

const analysis = computed(() => props.loaded?.analysis ?? null);
</script>

<template>
  <section class="slot" :class="`slot--${side.toLowerCase()}`">
    <header class="slot__head">
      <span class="slot__tag">{{ side }} 槽位</span>
      <h3>{{ label }}</h3>
    </header>

    <p v-if="!loaded" class="slot__empty">尚未读入讲解包</p>

    <div v-else class="slot__body">
      <div class="slot__meta">
        <strong>{{ loaded.pkg.name }}</strong>
        <span class="chip chip--muted">{{ loaded.pkg.group }} · 修订 {{ loaded.pkg.revision }}</span>
        <span class="chip chip--muted">包 id:{{ loaded.pkg.packageId }}</span>
      </div>
      <div class="slot__counts">
        <span class="chip chip--card">卡片 {{ loaded.pkg.cards.length }}</span>
        <span class="chip chip--file">附件 {{ loaded.pkg.files.length }}</span>
        <span class="chip chip--jump">引用 {{ loaded.analysis.refs.length }}</span>
      </div>

      <div v-if="analysis" class="diag">
        <p class="diag__title">包内完整性检查</p>
        <ul class="diag__list">
          <li v-for="d in analysis.perCard" :key="d.cardId" :class="d.usable ? 'ok' : 'bad'">
            <span class="status-dot" :class="d.usable ? 'ok' : 'bad'" />
            <span class="diag__card">{{ d.cardId }}</span>
            <template v-if="d.usable">
              <span class="diag__ok">进来即可用,引用全部能在包内解析</span>
            </template>
            <template v-else>
              <ul class="diag__miss">
                <li v-for="m in d.missingAttachments" :key="`att-${m}`">
                  缺附件 <code>{{ m }}</code>(哈希 {{ shortHash(loaded.cardHash[d.cardId]) }})
                </li>
                <li v-for="m in d.missingJumps" :key="`jump-${m}`">
                  缺跳转目标卡片 <code>{{ m }}</code>
                </li>
              </ul>
            </template>
          </li>
        </ul>
        <p v-if="analysis.unreferencedFiles.length" class="diag__unref">
          无引用附件(本包没卡片用它):
          <code v-for="p in analysis.unreferencedFiles" :key="p">{{ p }}</code>
        </p>
      </div>
    </div>

    <p v-if="error" class="slot__error">{{ error }}</p>

    <footer class="slot__actions">
      <button class="btn" type="button" @click="emit('load-sample')">
        载入{{ side === 'A' ? '尖顶城堡(A)' : '圆顶城堡(B)' }}内置包
      </button>
      <label class="btn btn--ghost">
        从 JSON 文件读入
        <input
          type="file"
          accept="application/json,.json"
          hidden
          @change="(ev) => { const f = (ev.target as HTMLInputElement).files?.[0]; if (f) emit('load-file', f); }"
        />
      </label>
      <button v-if="loaded" class="btn btn--ghost btn--danger" type="button" @click="emit('unload')">
        移出此槽
      </button>
    </footer>
  </section>
</template>
