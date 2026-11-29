<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { conflictKindLabels } from '../merge/labels'
import { useStore } from '../store'
import type { ConflictBlock, Resolution, ResolutionChoice } from '../merge/types'

const props = defineProps<{ block: ConflictBlock; staleResolution?: Resolution }>()
const store = useStore()
const ex = store.currentExercise

const existing = computed(() => store.mergedState.resolutions.get(props.block.blockId))
const isStale = computed(() => Boolean(props.staleResolution))

const meta = computed(() => conflictKindLabels[props.block.conflict])
const activeChoice = computed<ResolutionChoice | null>(() => existing.value?.choice ?? null)

const editing = ref(false)
const manualText = ref('')

function startManual(): void {
  manualText.value = store.manualDraft(props.block).join('\n\n')
  editing.value = true
}

function saveManualEdit(): void {
  const texts = manualText.value.split(/\n\n+/).map((t) => t.trim()).filter(Boolean)
  store.saveManual(props.block, texts)
  editing.value = false
}

function cancelManual(): void {
  editing.value = false
}

watch(
  () => props.block.blockId,
  () => {
    editing.value = false
  },
)

const oursEmpty = computed(() => props.block.oursDeleted || props.block.oursParas.length === 0)
const theirsEmpty = computed(() => props.block.theirsDeleted || props.block.theirsParas.length === 0)

function sideName(side: 'ours' | 'theirs'): string {
  return side === 'ours' ? ex.oursLabel : ex.theirsLabel
}
</script>

<template>
  <article
    :id="`conflict-${block.blockId}`"
    class="block-card conflict-card"
    :class="{ focused: store.focusedBlockId === block.blockId, stale: isStale }"
  >
    <header class="block-head">
      <span class="block-id">{{ block.blockId }}</span>
      <span class="block-badge conflict-badge">需要人工判断</span>
      <span class="reason-label">{{ meta.label }}</span>
    </header>
    <p class="reason-hint muted">{{ meta.hint }}</p>

    <!-- 过期重审横幅：目标分支追加提交导致旧决定的依据发生变化 -->
    <div v-if="isStale && staleResolution" class="stale-banner">
      <strong>旧决定已过期，请重审：</strong>
      目标分支的新提交改动了这块冲突的来源内容。你之前的选择是「{{
        staleResolution.choice === 'manual'
          ? '手工编辑'
          : staleResolution.choice === 'ours'
            ? sideName('ours')
            : sideName('theirs')
      }}」，旧文本如下，确认或修改后重新保存即可。
      <div class="stale-old-text">
        <p v-for="(t, i) in staleResolution.texts" :key="i">{{ t }}</p>
        <p v-if="!staleResolution.texts.length" class="muted">（旧决定为删除该段，无保留文本）</p>
      </div>
    </div>

    <div class="conflict-columns">
      <section class="conflict-col">
        <h4>共同版本（原有内容）</h4>
        <div v-if="block.baseParas.length" class="para-stack">
          <div v-for="para in block.baseParas" :key="para.id" class="para-box para-base">
            <span class="inline-id">{{ para.id }}</span>{{ para.text }}
          </div>
        </div>
        <p v-else class="muted">无（该位置原本没有段落，属于双方新增冲突）</p>
      </section>

      <section class="conflict-col">
        <h4>{{ sideName('ours') }}</h4>
        <div v-if="!oursEmpty" class="para-stack">
          <div v-for="para in block.oursParas" :key="para.id" class="para-box para-ours">
            <span class="inline-id">{{ para.id }}</span>{{ para.text }}
            <button class="link-btn" @click="store.locateInDiff('ours', para.id)">在分支改动中查看 ↗</button>
          </div>
        </div>
        <p v-else class="muted">该侧选择删除此段</p>
      </section>

      <section class="conflict-col">
        <h4>{{ sideName('theirs') }}</h4>
        <div v-if="!theirsEmpty" class="para-stack">
          <div v-for="para in block.theirsParas" :key="para.id" class="para-box para-theirs">
            <span class="inline-id">{{ para.id }}</span>{{ para.text }}
            <button class="link-btn" @click="store.locateInDiff('theirs', para.id)">在分支改动中查看 ↗</button>
          </div>
        </div>
        <p v-else class="muted">该侧选择删除此段</p>
      </section>
    </div>

    <!-- 手工编辑模式 -->
    <div v-if="editing" class="manual-editor">
      <label class="editor-label">
        手工决定内容（段落之间空一行分隔；留空保存等于删除该段）
      </label>
      <textarea v-model="manualText" rows="6" placeholder="在这里拼合、改写两边的内容…"></textarea>
      <div class="editor-actions">
        <button class="btn btn-primary" @click="saveManualEdit">保存手工决定</button>
        <button class="btn" @click="cancelManual">取消</button>
      </div>
    </div>

    <!-- 选择操作区：每块独立决定，不处理也不影响其他块 -->
    <div v-else class="conflict-actions">
      <button
        class="btn"
        :class="{ chosen: activeChoice === 'ours' }"
        :disabled="oursEmpty"
        :title="oursEmpty ? '该侧是删除操作，没有可选文本' : ''"
        @click="store.chooseSide(block, 'ours')"
      >
        采用{{ sideName('ours') }}{{ oursEmpty ? '（删除）' : '' }}
      </button>
      <button
        class="btn"
        :class="{ chosen: activeChoice === 'theirs' }"
        :disabled="theirsEmpty"
        :title="theirsEmpty ? '该侧是删除操作，没有可选文本' : ''"
        @click="store.chooseSide(block, 'theirs')"
      >
        采用{{ sideName('theirs') }}{{ theirsEmpty ? '（删除）' : '' }}
      </button>
      <button class="btn" :class="{ chosen: activeChoice === 'manual' }" @click="startManual">
        拼合 / 手工编辑
      </button>
      <button v-if="existing" class="btn btn-ghost" @click="store.clearResolution(block.blockId)">
        撤销决定，重新考虑
      </button>
    </div>

    <!-- 已保存决定的预览 + 来源反查 -->
    <div v-if="existing && !editing" class="decision-box" :class="`choice-${existing.choice}`">
      <div class="decision-head">
        <span class="decision-tag">
          当前决定：{{
            existing.choice === 'manual'
              ? '手工编辑'
              : existing.choice === 'ours'
                ? `采用${sideName('ours')}`
                : `采用${sideName('theirs')}`
          }}
        </span>
        <button class="link-btn" @click="startManual">继续微调</button>
      </div>
      <p v-for="(t, i) in existing.texts" :key="i" class="decision-para">{{ t }}</p>
      <p v-if="!existing.texts.length" class="muted">决定删除该段，合并稿中不保留内容。</p>

      <!-- 手工决定可反查最初是哪两段引起的冲突 -->
      <details v-if="existing.choice === 'manual'" class="provenance">
        <summary>这个手工决定由哪两段引起？反查来源</summary>
        <div class="provenance-body">
          <div v-if="block.oursParas.length" class="prov-col">
            <strong>来自 {{ sideName('ours') }}：</strong>
            <p v-for="para in block.oursParas" :key="para.id">
              <span class="inline-id">{{ para.id }}</span>{{ para.text }}
              <button class="link-btn" @click="store.locateInDiff('ours', para.id)">分支改动中查看 ↗</button>
            </p>
          </div>
          <div v-if="block.theirsParas.length" class="prov-col">
            <strong>来自 {{ sideName('theirs') }}：</strong>
            <p v-for="para in block.theirsParas" :key="para.id">
              <span class="inline-id">{{ para.id }}</span>{{ para.text }}
              <button class="link-btn" @click="store.locateInDiff('theirs', para.id)">分支改动中查看 ↗</button>
            </p>
          </div>
          <div v-if="block.baseParas.length" class="prov-col">
            <strong>共同版本原文：</strong>
            <p v-for="para in block.baseParas" :key="para.id">
              <span class="inline-id">{{ para.id }}</span>{{ para.text }}
            </p>
          </div>
        </div>
      </details>
    </div>
  </article>
</template>
