<script setup lang="ts">
import type { AddCheck, RemoveCheck } from '../engine/types'
import { SLOT_LABEL } from '../engine/wardrobe'

const props = defineProps<{
  mode: 'add' | 'remove'
  itemName?: string
  addCheck?: AddCheck | null
  removeCheck?: RemoveCheck | null
}>()
</script>

<template>
  <div class="verdict" :class="`verdict--${props.mode}`">
    <div v-if="props.itemName" class="verdict__head">
      <span class="eyebrow">{{ props.mode === 'add' ? '试加' : '试取' }}</span>
      <h4>{{ props.itemName }}</h4>
    </div>

    <template v-if="props.mode === 'add' && props.addCheck">
      <p
        class="verdict__message"
        :class="{
          'verdict__message--ok': props.addCheck.status === 'ready' || props.addCheck.status === 'worn',
          'verdict__message--warn': props.addCheck.status === 'missing-companion',
          'verdict__message--bad': props.addCheck.status === 'blocked',
        }"
      >
        {{ props.addCheck.message }}
      </p>
      <ul v-if="props.addCheck.blockers.length" class="verdict__list">
        <li v-for="(b, i) in props.addCheck.blockers" :key="i">
          <span class="chip chip--danger">{{ b.type === 'incompatible' ? '相冲' : b.type === 'same-slot' ? '同位' : '被挡' }}</span>
          <span>{{ b.message }}</span>
        </li>
      </ul>
      <p v-if="props.addCheck.status === 'worn'" class="verdict__tip muted">
        要取下它，切到「试取」再看一次。
      </p>
      <ul v-if="props.addCheck.missingCompanions.length" class="verdict__list">
        <li v-for="m in props.addCheck.missingCompanions" :key="m.id">
          <span class="chip chip--gold">缺搭配</span>
          <span>还差「{{ m.name }}」<span class="muted">（{{ SLOT_LABEL[m.slot] }}，层{{ m.layer }}）</span></span>
        </li>
      </ul>
    </template>

    <template v-if="props.mode === 'remove' && props.removeCheck">
      <p
        class="verdict__message"
        :class="{
          'verdict__message--ok': props.removeCheck.status === 'removable',
          'verdict__message--bad': props.removeCheck.status === 'blocked',
        }"
      >
        {{ props.removeCheck.message }}
      </p>
      <ul v-if="props.removeCheck.blockers.length" class="verdict__list">
        <li v-for="(b, i) in props.removeCheck.blockers" :key="i">
          <span class="chip" :class="b.type === 'same-slot' ? 'chip--muted' : 'chip--danger'">
            {{ b.type === 'same-slot' ? '同位' : '先取' }}
          </span>
          <span>{{ b.message }}</span>
        </li>
      </ul>
    </template>

    <p v-if="!props.itemName" class="verdict__hint muted">
      点衣箱里任一件，这里会说明它被谁挡住、还缺什么搭配件。
    </p>
  </div>
</template>

<style scoped>
.verdict {
  border: 1px dashed var(--line);
  border-radius: 11px;
  padding: 12px 14px;
  background: rgba(255, 253, 248, 0.6);
  min-height: 96px;
}

.verdict__head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 8px;
}

.verdict__head h4 {
  font-size: 15px;
  font-weight: 600;
}

.verdict__message {
  font-size: 13px;
  line-height: 1.7;
  margin-bottom: 8px;
}

.verdict__message--ok {
  color: var(--teal);
}

.verdict__message--warn {
  color: #8a6a1e;
}

.verdict__message--bad {
  color: var(--danger);
}

.verdict__list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 6px;
}

.verdict__list li {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--ink-soft);
}

.verdict__tip {
  font-size: 11.5px;
}

.verdict__hint {
  font-size: 12.5px;
  line-height: 1.7;
}
</style>
