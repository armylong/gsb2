<script setup lang="ts">
import { computed, ref } from 'vue'
import { board } from '../state/board'
import type { Phase, ShowTransition } from '../engine/types'
import TransitionTimeline from '../components/TransitionTimeline.vue'
import LookCard from '../components/LookCard.vue'
import ItemPill from '../components/ItemPill.vue'
import { SLOT_ORDER, SLOT_LABEL } from '../engine/wardrobe'

const segIndex = ref(0)
const phase = ref<Phase>('pre')
const hoverId = ref<string | null>(null)

const seg = computed(() => board.show.segments[segIndex.value])

const withinTransition = computed<ShowTransition>(() => {
  return board.transitions.find((x) => x.fromSeg === segIndex.value && x.toSeg === segIndex.value)!
})
const withinPlan = computed(() => board.planOf(withinTransition.value))

const incomingTransition = computed(() =>
  board.transitions.find((x) => x.toSeg === segIndex.value && x.kind === 'between'),
)
const incomingPlan = computed(() => (incomingTransition.value ? board.planOf(incomingTransition.value) : null))

const tempList = computed(() => withinPlan.value.temporary)

const highlight = computed(() => [
  ...withinPlan.value.sequence.map((s) => s.item.id),
  ...tempList.value.map((t) => t.id),
])

const hoverHighlight = computed(() =>
  hoverId.value ? [...highlight.value, hoverId.value] : highlight.value,
)

const wardrobeGroups = computed(() =>
  SLOT_ORDER.map((slot) => ({
    slot,
    label: SLOT_LABEL[slot],
    items: board.show.wardrobe.filter((it) => it.slot === slot),
  })).filter((g) => g.items.length),
)

const currentItems = computed(() => board.state.drafts[seg.value.id][phase.value])

const dirty = computed(() => {
  const original = seg.value[phase.value].items
  return original.length !== currentItems.value.length || original.some((id) => !currentItems.value.includes(id))
})

const rejectMsg = ref('')
let rejectTimer: ReturnType<typeof setTimeout> | undefined

function toggle(itemId: string): void {
  const ok = board.toggleDraftItem(seg.value.id, phase.value, itemId)
  if (!ok) {
    rejectMsg.value = `「${board.findItem(board.show, itemId)?.name ?? itemId}」会和已有的一件占同一位置，已拦下`
    if (rejectTimer) clearTimeout(rejectTimer)
    rejectTimer = setTimeout(() => (rejectMsg.value = ''), 2600)
  }
}

function resetSeg(): void {
  board.resetSegment(segIndex.value)
  hoverId.value = null
}
</script>

<template>
  <div class="changewrap">
    <div class="segbar">
      <button
        v-for="(s, i) in board.show.segments"
        :key="s.id"
        type="button"
        class="segbar__btn"
        :class="{ 'segbar__btn--on': i === segIndex }"
        @click="segIndex = i; hoverId = null"
      >
        <span class="segbar__idx">{{ i + 1 }}</span>
        <span>{{ s.title }}</span>
        <span v-if="s.tags?.length" class="segbar__tag">{{ s.tags.join(' · ') }}</span>
      </button>
    </div>

    <div class="changewrap__grid">
      <section class="card">
        <div class="card__head">
          <div>
            <span class="eyebrow">{{ seg.title }}</span>
            <h3 class="card__title">段内前后两套</h3>
            <p class="card__sub">{{ seg.brief }}</p>
          </div>
          <button class="btn btn--ghost btn--small" type="button" @click="resetSeg">重置本段</button>
        </div>
        <div class="card__body">
          <div class="lookpair">
            <LookCard
              :look="board.draftLook(seg.id, 'pre')"
              title="入场"
              :highlight="hoverId ? [hoverId] : []"
              :caption="`${seg.pre.items.length} 件`"
            />
            <div class="lookpair__arrow">
              <span class="lookpair__arrownum">{{ withinPlan.actions }}</span>
              <span class="lookpair__arrowlabel">步</span>
            </div>
            <LookCard
              :look="board.draftLook(seg.id, 'post')"
              title="出场"
              :highlight="hoverHighlight"
              :caption="`${seg.post.items.length} 件`"
            />
          </div>

          <div class="dirtybar" :class="{ 'dirtybar--dirty': dirty }">
            <span class="eyebrow">局部修改</span>
            <span>
              正在改「{{ phase === 'pre' ? '入场' : '出场' }}」套
              <template v-if="dirty"> · 已偏离样例，换装与导出会跟着变</template>
              <template v-else> · 与样例一致</template>
            </span>
            <span v-if="!withinPlan.feasible" class="chip chip--danger">本段换装不可行</span>
          </div>

          <div class="editor">
            <div class="editor__phases">
              <button
                v-for="p in (['pre', 'post'] as Phase[])"
                :key="p"
                type="button"
                class="editor__phase"
                :class="{ 'editor__phase--on': phase === p }"
                @click="phase = p; hoverId = null"
              >
                {{ p === 'pre' ? '改入场套' : '改出场套' }}
              </button>
            </div>
            <p v-if="rejectMsg" class="rejectmsg">{{ rejectMsg }}</p>
            <div class="editor__list">
              <div v-for="group in wardrobeGroups" :key="group.slot" class="editor__group">
                <span class="editor__slot">{{ group.label }}</span>
                <div class="editor__chips">
                  <button
                    v-for="it in group.items"
                    :key="it.id"
                    type="button"
                    class="editswatch"
                    :class="{ 'editswatch--on': currentItems.includes(it.id) }"
                    :title="it.name"
                    @click="toggle(it.id)"
                  >
                    <span class="swatch" :style="{ background: it.color }" aria-hidden="true" />
                    <span>{{ it.name }}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card__head">
          <div>
            <span class="eyebrow">换装清单</span>
            <h3 class="card__title">本段要拿掉 / 要加上</h3>
          </div>
          <span class="chip chip--teal">{{ withinPlan.sequence.length }} 个动作 · 共 {{ withinPlan.actions }} 步</span>
        </div>
        <div class="card__body">
          <TransitionTimeline
            :transition="withinTransition"
            :plan="withinPlan"
           
            @hover="hoverId = $event"
          />
        </div>
      </section>

      <section class="card changewrap__incoming">
        <div class="card__head">
          <div>
            <span class="eyebrow">段间衔接</span>
            <h3 class="card__title">
              {{ incomingTransition ? incomingTransition.label : '第一段没有上一段' }}
            </h3>
          </div>
          <span v-if="incomingPlan" class="chip" :class="incomingPlan.feasible ? 'chip--teal' : 'chip--danger'">
            {{ incomingPlan.feasible ? `${incomingPlan.actions} 步` : '无解' }}
          </span>
        </div>
        <div class="card__body">
          <div v-if="!incomingPlan" class="muted incoming__none">
            上一段还没有出场套，本段直接进入即可。
          </div>
          <template v-else>
            <div class="incoming__pairs">
              <div class="incoming__side">
                <span class="eyebrow">上一段出场</span>
                <p class="incoming__count muted">
                  {{ board.show.segments[incomingTransition!.fromSeg].title }} · {{ incomingPlan.from.items.length }} 件
                </p>
              </div>
              <div class="incoming__side">
                <span class="eyebrow">本段入场</span>
                <p class="incoming__count muted">{{ incomingPlan.to.items.length }} 件</p>
              </div>
            </div>
            <div class="incoming__quick">
              <div>
                <span class="eyebrow">拿掉</span>
                <div class="incoming__chips">
                  <ItemPill
                    v-for="s in incomingPlan.sequence.filter((x) => x.action === 'remove')"
                    :key="s.item.id"
                    :item="s.item"
                    :sub-of="s.temp ? '临时' : undefined"
                  />
                  <span v-if="!incomingPlan.sequence.some((x) => x.action === 'remove')" class="muted">—</span>
                </div>
              </div>
              <div>
                <span class="eyebrow">加上</span>
                <div class="incoming__chips">
                  <ItemPill
                    v-for="s in incomingPlan.sequence.filter((x) => x.action === 'add')"
                    :key="`${s.item.id}-${s.order}`"
                    :item="s.item"
                    :sub-of="s.temp ? '复位' : undefined"
                  />
                  <span v-if="!incomingPlan.sequence.some((x) => x.action === 'add')" class="muted">—</span>
                </div>
              </div>
            </div>
            <p class="incoming__preserve">
              已穿对的 {{ incomingPlan.kept.length }} 件保留不动<template v-if="incomingPlan.temporary.length">
                ；{{ incomingPlan.temporary.map((t) => t.name).join('、') }} 只需临时让位，换完复位</template>。
            </p>
            <div v-if="incomingPlan.problems.length" class="incoming__issues">
              <span v-for="(p, i) in incomingPlan.problems" :key="i" class="chip chip--danger">{{ p.message }}</span>
            </div>
          </template>

          <div v-if="incomingPlan" class="incoming__hint muted">
            用到的件：{{ incomingPlan.sequence.map((s) => s.item.name).join('、') }}
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.changewrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.segbar {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.segbar__btn {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--line-soft);
  background: var(--card);
  border-radius: 10px;
  padding: 9px 14px;
  font-size: 13px;
  color: var(--ink-soft);
  box-shadow: var(--shadow);
}

.segbar__btn--on {
  border-color: var(--ink);
  color: var(--ink);
}

.segbar__idx {
  width: 19px;
  height: 19px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 11px;
  background: var(--paper-deep);
  color: var(--ink-soft);
}

.segbar__btn--on .segbar__idx {
  background: var(--ink);
  color: var(--paper);
}

.segbar__tag {
  font-size: 10px;
  color: var(--ink-faint);
  border-left: 1px solid var(--line-soft);
  padding-left: 8px;
}

.changewrap__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}

.changewrap__incoming {
  grid-column: 1 / -1;
}

.lookpair {
  display: grid;
  grid-template-columns: 1fr 40px 1fr;
  gap: 8px;
  align-items: stretch;
}

.lookpair__arrow {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--ink-faint);
}

.lookpair__arrownum {
  font-size: 17px;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.lookpair__arrowlabel {
  font-size: 10px;
  letter-spacing: 0.1em;
}

.dirtybar {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 14px 0;
  padding: 8px 11px;
  border-radius: 8px;
  border: 1px dashed var(--line);
  font-size: 12px;
  color: var(--ink-soft);
  flex-wrap: wrap;
}

.dirtybar--dirty {
  border-color: #d8c290;
  background: rgba(242, 232, 207, 0.4);
  color: #7c611f;
}

.editor {
  border-top: 1px dashed var(--line-soft);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.editor__phases {
  display: flex;
  gap: 6px;
}

.editor__phase {
  border: 1px solid var(--line-soft);
  background: var(--card);
  border-radius: 999px;
  padding: 4px 13px;
  font-size: 12px;
  color: var(--ink-soft);
}

.editor__phase--on {
  border-color: var(--ink);
  color: var(--ink);
  background: var(--paper);
}

.rejectmsg {
  font-size: 11.5px;
  color: var(--danger);
  background: #f7e3df;
  border: 1px dashed #d8b2ac;
  border-radius: 7px;
  padding: 6px 9px;
}

.editor__list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 280px;
  overflow-y: auto;
  padding-right: 4px;
}

.editor__group {
  display: grid;
  grid-template-columns: 40px 1fr;
  gap: 6px;
  align-items: center;
}

.editor__slot {
  font-size: 10.5px;
  color: var(--ink-faint);
}

.editor__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.editswatch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: transparent;
  padding: 3px 7px;
  font-size: 11.5px;
  color: var(--ink-faint);
}

.editswatch--on {
  border-color: var(--ink-soft);
  background: var(--paper);
  color: var(--ink);
}

.incoming__pairs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 12px;
}

.incoming__count {
  font-size: 12px;
  margin-top: 3px;
}

.incoming__quick {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.incoming__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 5px;
}

.incoming__preserve {
  font-size: 12px;
  color: var(--ink-soft);
  margin-top: 12px;
  line-height: 1.7;
}

.incoming__issues {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.incoming__none {
  font-size: 12.5px;
  line-height: 1.7;
}

.incoming__hint {
  font-size: 11.5px;
  margin-top: 10px;
}

@media (max-width: 980px) {
  .changewrap__grid {
    grid-template-columns: 1fr;
  }
  .lookpair {
    grid-template-columns: 1fr;
  }
  .lookpair__arrow {
    flex-direction: row;
    gap: 5px;
  }
}
</style>
