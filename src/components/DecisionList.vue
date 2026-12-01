<template>
  <div class="panel decisions-panel">
    <header class="panel-head">
      <div>
        <h3>决定列表</h3>
        <p class="muted small">
          共 {{ decisions.length }} 条 · 待应用 {{ counts.pending }} · 已批改 {{ counts.applied }} · 已保留
          {{ counts.kept }} · 与段落一一对应
        </p>
      </div>
      <div class="panel-actions">
        <label class="checkbox">
          <input v-model="onlyPending" type="checkbox" />
          <span>只看待应用</span>
        </label>
      </div>
    </header>

    <div class="panel-body">
      <div v-if="!visibleGroups.length" class="empty-panel muted">
        还没有决定。选中命中后点“确认保留”或选择替代写法，决定会按所属段落列在这里。
      </div>

      <section v-for="group in visibleGroups" :key="group.paragraphId" class="decision-group">
        <header class="decision-group-head">
          <span class="tag" :class="group.sectionType">{{ SECTION_LABELS[group.sectionType] }}</span>
          <strong>{{ group.paragraphTitle }}</strong>
          <span class="muted small">{{ group.paragraphId }}</span>
          <button class="link" @click="focus(group.paragraphId)">在正文中查看</button>
        </header>

        <div class="decision-row" v-for="decision in group.decisions" :key="decision.id">
          <span class="pill" :class="decision.status">{{ DECISION_STATUS_LABELS[decision.status] }}</span>
          <span class="decision-text">“{{ decision.matchedText }}”</span>
          <span class="decision-rule muted small">{{ decision.ruleLabel }}</span>
          <span class="decision-action">
            {{
              decision.action === 'keep' ? '保留' : `→ “${decision.replacement}”`
            }}
          </span>
          <span v-if="conflictIds.has(decision.id)" class="pill conflict">冲突待定位</span>
          <button class="link" @click="$emit('remove', decision.id)">删除</button>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Decision, SectionType } from '../core/types'
import { DECISION_STATUS_LABELS, SECTION_LABELS } from '../labels'
import { paragraphById, conflictDecisionIds } from '../state/store'

interface DecisionGroup {
  paragraphId: string
  paragraphTitle: string
  sectionType: SectionType
  decisions: Decision[]
}

interface Props {
  decisions: Decision[]
  focusParagraph: (paragraphId: string) => void
}

const props = defineProps<Props>()
defineEmits<{ remove: [decisionId: string] }>()

const onlyPending = ref(false)
const conflictIds = computed(() => conflictDecisionIds.value)

const counts = computed(() => ({
  pending: props.decisions.filter((item) => item.status === 'pending').length,
  applied: props.decisions.filter((item) => item.status === 'applied').length,
  kept: props.decisions.filter((item) => item.status === 'kept').length,
}))

const visibleGroups = computed<DecisionGroup[]>(() => {
  const filtered = onlyPending.value
    ? props.decisions.filter((item) => item.status === 'pending')
    : props.decisions
  const groups = new Map<string, DecisionGroup>()
  filtered.forEach((decision) => {
    const paragraph = paragraphById.get(decision.paragraphId)
    const group = groups.get(decision.paragraphId) ?? {
      paragraphId: decision.paragraphId,
      paragraphTitle: paragraph?.title ?? decision.paragraphId,
      sectionType: paragraph?.sectionType ?? 'guide',
      decisions: [],
    }
    group.decisions.push(decision)
    groups.set(decision.paragraphId, group)
  })
  return [...groups.values()]
})

function focus(paragraphId: string) {
  props.focusParagraph(paragraphId)
}
</script>
