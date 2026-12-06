<script setup lang="ts">
import { computed } from 'vue'
import SourceEditor from './components/SourceEditor.vue'
import ProofColumn from './components/ProofColumn.vue'
import Inspector from './components/Inspector.vue'
import { useProof } from './composables/useProof'

const store = useProof()

const overflowTokenIds = computed(() => {
  const s = new Set<string>()
  for (const layout of [store.wideLayout.value, store.narrowLayout.value]) {
    for (const line of layout.lines) {
      for (const f of line.fragments) if (f.overflow) s.add(f.tokenId)
    }
  }
  return s
})

const siblings = computed(() =>
  store.selectedToken.value ? store.siblingsOf(store.selectedToken.value) : [],
)

const activeNote = computed(() => store.samples[store.activeSample.value]?.note ?? '')

function onFontSize(e: Event): void {
  store.fontSize.value = Number((e.target as HTMLInputElement).value)
}

function printProof(): void {
  window.print()
}
</script>

<template>
  <div class="app">
    <header class="topbar">
      <h1>窄栏断词校样 <span>Hyphenation Proof</span></h1>
      <div class="top-controls">
        <label>
          字号
          <input
            type="range"
            min="11"
            max="28"
            :value="store.fontSize.value"
            @input="onFontSize"
          />
          <span class="num">{{ store.fontSize.value }}px</span>
        </label>
        <button class="mini-btn" type="button" @click="printProof">
          打印 / 导出 PDF
        </button>
      </div>
    </header>

    <div class="samples">
      <span>演示文本：</span>
      <button
        v-for="(s, i) in store.samples"
        :key="s.name"
        type="button"
        class="sample-btn"
        :class="{ active: i === store.activeSample.value }"
        @click="store.loadSample(i)"
      >
        {{ s.name }}
      </button>
      <p class="sample-note">{{ activeNote }}</p>
    </div>

    <main class="workspace">
      <SourceEditor
        v-model="store.source.value"
        :tokens="store.tokens.value"
        :selected-token-id="store.selectedTokenId.value"
        :pushed-token-id="store.pushDiff.value?.tokenId ?? null"
        :overflow-token-ids="overflowTokenIds"
        @select-token="store.selectToken"
      />

      <div class="columns">
        <ProofColumn
          title="大栏"
          column-key="wide"
          :layout="store.wideLayout.value"
          :width="store.wideWidth.value"
          :min="store.WIDE_MIN"
          :max="store.COLUMN_MAX"
          :font-size="store.fontSize.value"
          :critical="store.wideCritical.value"
          :selected-token-id="store.selectedTokenId.value"
          :selected-line-key="store.selectedLineKey.value"
          :pushed-token-id="store.pushDiff.value?.tokenId ?? null"
          @update:width="(v) => (store.wideWidth.value = v)"
          @select-line="store.selectLine"
          @select-token="store.selectToken"
        />
        <ProofColumn
          title="小栏"
          column-key="narrow"
          :layout="store.narrowLayout.value"
          :width="store.narrowWidth.value"
          :min="store.NARROW_MIN"
          :max="store.COLUMN_MAX"
          :font-size="store.fontSize.value"
          :critical="store.narrowCritical.value"
          :selected-token-id="store.selectedTokenId.value"
          :selected-line-key="store.selectedLineKey.value"
          :pushed-token-id="store.pushDiff.value?.tokenId ?? null"
          @update:width="(v) => (store.narrowWidth.value = v)"
          @select-line="store.selectLine"
          @select-token="store.selectToken"
        />
      </div>

      <Inspector
        :token="store.selectedToken.value"
        :siblings="siblings"
        :override-of="store.overrideOf"
        :wide-layout="store.wideLayout.value"
        :narrow-layout="store.narrowLayout.value"
        :selected-line-key="store.selectedLineKey.value"
        :push-info="store.pushDiff.value"
        @set-breaks="store.setCustomBreaks"
        @reset="store.resetOverride"
        @select-token="store.selectToken"
      />
    </main>

    <section class="print-sheet" aria-hidden="true">
      <h2>可打印校样（保留行尾临时连字符与折行）</h2>
      <div
        v-for="(layoutResult, ci) in [store.wideLayout.value, store.narrowLayout.value]"
        :key="ci"
        class="print-col"
      >
        <h3>{{ ci === 0 ? '大栏' : '小栏' }} · {{ layoutResult.width }}px / {{ layoutResult.fontSize }}px</h3>
        <div
          v-for="line in layoutResult.lines"
          :key="line.id"
          class="print-line"
          :class="{ 'para-start': line.paragraphStart, overflow: line.overflow }"
        >
          <template v-for="(f, i) in line.fragments" :key="i">{{ f.text }}</template>
        </div>
      </div>
    </section>

    <footer class="legend">
      <span><i class="sw soft"></i>临时行尾连字符（复制时去除）</span>
      <span><i class="sw hard"></i>原文连字符（复制时保留）</span>
      <span><i class="sw over"></i>无合法断点 · 溢出</span>
      <span><i class="sw push"></i>窄栏中第一个被挤下一行的词</span>
    </footer>
  </div>
</template>
