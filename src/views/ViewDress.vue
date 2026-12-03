<script setup lang="ts">
import { computed, ref } from 'vue'
import { board } from '../state/board'
import WardrobeList from '../components/WardrobeList.vue'
import VerdictPanel from '../components/VerdictPanel.vue'
import LookCard from '../components/LookCard.vue'
import ItemPill from '../components/ItemPill.vue'
import { SLOT_LABEL } from '../engine/wardrobe'

const mode = ref<'add' | 'remove'>('add')
const picked = ref<string | null>(null)

const look = computed(() => board.sandboxLook())

const addCheck = computed(() =>
  mode.value === 'add' && picked.value ? board.sandboxCheck(picked.value) : null,
)
const removeCheck = computed(() =>
  mode.value === 'remove' && picked.value ? board.sandboxRemove(picked.value) : null,
)

const pickedDef = computed(() =>
  picked.value ? board.show.wardrobe.find((it) => it.id === picked.value) : undefined,
)

const subsMap = computed(() => board.state.subs)

const substituteList = computed(() =>
  board.show.substitutes.map((s) => ({
    sub: s,
    original: board.show.wardrobe.find((it) => it.id === s.replaces),
    active: board.state.subs[s.replaces] === s.id,
    replacesName: board.show.wardrobe.find((it) => it.id === s.replaces)?.name ?? s.replaces,
  })),
)

const sandboxSubsActive = computed(() =>
  look.value.items.filter((it) => it.viaSub).map((it) => it.viaSub!),
)

function pickItem(id: string): void {
  picked.value = id
}

function act(): void {
  if (!picked.value) return
  if (mode.value === 'add') {
    const ok = board.sandboxAdd(picked.value)
    if (ok) picked.value = null
  } else {
    const ok = board.sandboxRemoveDo(picked.value)
    if (ok) picked.value = null
  }
}

const canAct = computed(() => {
  if (!picked.value || !pickedDef.value) return false
  const s = mode.value === 'add' ? addCheck.value?.status : removeCheck.value?.status
  return s === 'ready' || s === 'missing-companion' || s === 'removable'
})

function loadFrom(segId: string, phase: 'pre' | 'post'): void {
  const i = board.show.segments.findIndex((s) => s.id === segId)
  if (i >= 0) {
    board.sandboxLoad(i, phase)
    picked.value = null
  }
}

function toggleSub(subId: string): void {
  const sub = board.findSub(subId)
  if (!sub) return
  const original = sub.replaces
  if (board.state.subs[original] === subId) board.commitSubstitute(original, null)
  else board.commitSubstitute(original, subId)
  picked.value = null
}
</script>

<template>
  <div class="dressview">
    <section class="card dressview__wardrobe">
      <div class="card__head">
        <div>
          <span class="eyebrow">试装沙盘</span>
          <h3 class="card__title">衣箱</h3>
          <p class="card__sub">假想样衣 · 色块代表衣料 · 先点一件看它被谁挡住</p>
        </div>
        <div class="dressview__tools">
          <div class="modebar">
            <button
              type="button"
              :aria-pressed="mode === 'add'"
              @click="mode = 'add'; picked = null"
            >试加</button>
            <button
              type="button"
              :aria-pressed="mode === 'remove'"
              @click="mode = 'remove'; picked = null"
            >试取</button>
          </div>
          <button class="btn btn--ghost btn--small" type="button" @click="board.sandboxClear(); picked = null">
            清空身上
          </button>
        </div>
      </div>
      <div class="card__body">
        <div class="dressview__load">
          <span class="eyebrow">载入一套</span>
          <div class="dressview__loadbtns">
            <button
              v-for="seg in board.show.segments"
              :key="seg.id"
              type="button"
              class="chip"
              @click="loadFrom(seg.id, 'pre')"
            >{{ seg.title }} 入场</button>
          </div>
        </div>
        <WardrobeList
          :items="board.show.wardrobe"
          :look="look"
          :mode="mode"
          :check-item="picked"
          :add-check="addCheck"
          :remove-check="removeCheck"
          :subs-map="subsMap"
          @pick="pickItem"
        />
      </div>
    </section>

    <aside class="dressview__side">
      <section class="card">
        <div class="card__head">
          <div>
            <span class="eyebrow">判定</span>
            <h3 class="card__title">{{ mode === 'add' ? '能不能加' : '能不能取' }}</h3>
          </div>
          <button class="btn btn--small" :disabled="!canAct" type="button" @click="act">
            {{ mode === 'add' ? '加上身' : '取下来' }}
          </button>
        </div>
        <div class="card__body">
          <VerdictPanel
            :mode="mode"
            :item-name="pickedDef?.name"
            :add-check="addCheck"
            :remove-check="removeCheck"
          />
          <div v-if="pickedDef" class="pickedmeta">
            <span class="chip">{{ SLOT_LABEL[pickedDef.slot] }}</span>
            <span class="chip">层 {{ pickedDef.layer }}</span>
            <span class="chip">{{ pickedDef.cost }} 步</span>
            <span v-if="pickedDef.locked" class="chip chip--danger">短换装锁定</span>
          </div>
          <p v-if="pickedDef?.note" class="pickednote">{{ pickedDef.note }}</p>
        </div>
      </section>

      <section class="card">
        <div class="card__head">
          <div>
            <span class="eyebrow">当前身上</span>
            <h3 class="card__title">沙盘成衣</h3>
          </div>
          <span class="chip chip--muted">{{ look.items.length }} 件</span>
        </div>
        <div class="card__body">
          <LookCard :look="look" title="沙盘" caption="沙盘只是试穿，不写回任何一段。" compact />
          <div v-if="sandboxSubsActive.length" class="activeSubs">
            <span
              v-for="s in sandboxSubsActive"
              :key="s.id"
              class="chip chip--teal"
            >{{ s.name }} 替代 {{ board.show.wardrobe.find((w) => w.id === s.replaces)?.name }}</span>
          </div>
        </div>
      </section>
    </aside>

    <section class="card dressview__subs">
      <div class="card__head">
        <div>
          <span class="eyebrow">替用品</span>
          <h3 class="card__title">先挑一件替用品试算</h3>
          <p class="card__sub">替用品可能改变后续动作数，或让某个配件不再适用。点一下即在本轮所有方案生效。</p>
        </div>
      </div>
      <div class="card__body">
        <ul class="subList">
          <li v-for="row in substituteList" :key="row.sub.id" class="subrow" :class="{ 'subrow--on': row.active }">
            <button
              type="button"
              class="subrow__pick"
              :class="{ 'subrow__pick--on': row.active }"
              @click="toggleSub(row.sub.id)"
            >
              <span class="swatch" :style="{ background: row.sub.color }" aria-hidden="true" />
              <span class="subrow__name">{{ row.sub.name }}</span>
              <span class="subrow__arrow">←</span>
              <span class="subrow__orig">{{ row.original?.name ?? row.replacesName }}</span>
              <span v-if="row.active" class="chip chip--teal">已选</span>
            </button>
            <div class="subrow__meta">
              <span class="chip" :class="row.sub.actionDelta < 0 ? 'chip--teal' : 'chip--gold'">
                {{ row.sub.actionDelta > 0 ? '+' : '' }}{{ row.sub.actionDelta }} 步
              </span>
              <span v-if="row.sub.invalidates?.length" class="chip chip--danger">
                让 {{ row.sub.invalidates.map((id) => board.show.wardrobe.find((w) => w.id === id)?.name).join('、') }} 不再适用
              </span>
            </div>
            <p class="subrow__reason">{{ row.sub.reason }}</p>
            <ul v-if="row.original" class="subrow__facts">
              <li>
                <ItemPill :item="row.original" show-slot />
                <span class="muted">→</span>
                <ItemPill :item="row.sub" show-slot />
              </li>
            </ul>
          </li>
        </ul>
      </div>
    </section>
  </div>
</template>

<style scoped>
.dressview {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}

.dressview__side {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.dressview__subs {
  grid-column: 1 / -1;
}

.dressview__tools {
  display: flex;
  align-items: center;
  gap: 10px;
}

.modebar {
  display: inline-flex;
  background: var(--paper-deep);
  border-radius: 999px;
  padding: 3px;
  border: 1px solid var(--line-soft);
}

.modebar button {
  border: 0;
  background: transparent;
  border-radius: 999px;
  padding: 5px 14px;
  font-size: 12.5px;
  color: var(--ink-soft);
  letter-spacing: 0.06em;
}

.modebar button[aria-pressed="true"] {
  background: var(--card);
  color: var(--ink);
  box-shadow: 0 1px 2px rgba(45, 35, 20, 0.14);
}

.dressview__load {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-bottom: 14px;
  margin-bottom: 14px;
  border-bottom: 1px dashed var(--line-soft);
}

.dressview__loadbtns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dressview__loadbtns .chip {
  cursor: pointer;
}

.dressview__loadbtns .chip:hover {
  border-color: var(--ink-soft);
  color: var(--ink);
}

.pickedmeta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}

.pickednote {
  margin-top: 10px;
  font-size: 12px;
  color: var(--ink-faint);
  line-height: 1.65;
}

.activeSubs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}

.subList {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 12px;
}

.subrow {
  border: 1px solid var(--line-soft);
  border-radius: 11px;
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  background: var(--card);
}

.subrow--on {
  border-color: #b6d0cc;
  background: linear-gradient(180deg, #f8fcfb, #eff7f5);
}

.subrow__pick {
  display: flex;
  align-items: center;
  gap: 7px;
  border: 1px solid var(--line-soft);
  border-radius: 8px;
  background: var(--paper);
  padding: 6px 8px;
  font-size: 12.5px;
  text-align: left;
  flex-wrap: wrap;
}

.subrow__pick:hover {
  border-color: var(--ink-soft);
}

.subrow__pick--on {
  background: var(--card);
  border-color: var(--teal);
}

.subrow__name {
  font-weight: 600;
}

.subrow__arrow {
  color: var(--ink-faint);
}

.subrow__orig {
  color: var(--ink-soft);
}

.subrow__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.subrow__reason {
  font-size: 11.5px;
  color: var(--ink-faint);
  line-height: 1.65;
}

.subrow__facts li {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 980px) {
  .dressview {
    grid-template-columns: 1fr;
  }
}
</style>
