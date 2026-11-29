<script setup lang="ts">
import { useStore } from '../store'

const store = useStore()
const ex = store.currentExercise

function jumpBack(blockId: string): void {
  store.setTab('merge')
  store.focusBlock(blockId)
}
</script>

<template>
  <section class="review-view">
    <div class="panel-head">
      <div>
        <h2>最终对比与确认</h2>
        <p class="muted">
          左中右三栏对照检查：合并稿、{{ ex.oursLabel }}、{{ ex.theirsLabel }}。
          合并稿里的未解决占位可以直接点回对应冲突块。
        </p>
      </div>
      <div class="nav-keys">
        <button
          class="btn"
          :disabled="!store.unresolved.length"
          @click="store.setTab('merge'); store.stepConflict(1)"
        >
          回到第一个未解决冲突
        </button>
      </div>
    </div>

    <div class="review-grid">
      <section class="review-col review-merged">
        <h3>合并稿（当前结果）</h3>
        <div class="doc-body">
          <template v-for="para in store.output.paragraphs" :key="para.id">
            <button
              v-if="store.output.placeholderByPara.has(para.id)"
              class="placeholder-line"
              @click="jumpBack(store.output.placeholderByPara.get(para.id)!)"
            >
              ⚠ {{ para.text }} — 点击回去解决
            </button>
            <p v-else class="doc-para">{{ para.text }}</p>
          </template>
        </div>
      </section>

      <section class="review-col">
        <h3>{{ ex.oursLabel }}</h3>
        <div class="doc-body">
          <p v-for="para in store.activeDoc.ours" :key="para.id" class="doc-para">
            <span class="inline-id subtle">{{ para.id }}</span>{{ para.text }}
          </p>
        </div>
      </section>

      <section class="review-col">
        <h3>{{ ex.theirsLabel }}</h3>
        <div class="doc-body">
          <p v-for="para in store.activeDoc.theirs" :key="para.id" class="doc-para">
            <span class="inline-id subtle">{{ para.id }}</span>{{ para.text }}
          </p>
        </div>
      </section>
    </div>

    <div class="confirm-bar">
      <div v-if="store.unresolved.length" class="confirm-warn">
        还有 {{ store.unresolved.length }} 个冲突块没有解决，无法生成最终结果。
      </div>
      <div v-else class="confirm-ok">全部冲突已解决，确认内容无误后生成独立结果文件。</div>
      <button
        class="btn btn-primary"
        :disabled="!store.output.resolved"
        @click="store.confirmResult()"
      >
        确认无误，生成合并结果
      </button>
    </div>
  </section>
</template>
