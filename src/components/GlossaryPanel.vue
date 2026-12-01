<template>
  <div class="panel glossary-panel">
    <header class="panel-head">
      <div>
        <h3>术语表与判定范围</h3>
        <p class="muted small">
          {{ rules.length }} 条规则，按“章节类型 + 语言”限定范围；重叠处的胜出顺序为：长度 → 优先级 → 适用范围 → 术语表顺序。
        </p>
      </div>
      <div class="panel-actions">
        <label class="field">
          <span>语言</span>
          <select v-model="language">
            <option value="all">全部</option>
            <option value="zh">中文</option>
            <option value="en">英文</option>
          </select>
        </label>
        <label class="field">
          <span>范围</span>
          <select v-model="scope">
            <option value="all">全部</option>
            <option v-for="type in SECTION_TYPES" :key="type" :value="type">
              {{ SECTION_LABELS[type] }}
            </option>
          </select>
        </label>
      </div>
    </header>

    <div class="panel-body">
      <table class="glossary-table">
        <thead>
          <tr>
            <th>术语</th>
            <th>语言</th>
            <th>适用范围</th>
            <th>优先级</th>
            <th>首选</th>
            <th>允许 / 待替换写法</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="rule in visibleRules" :key="rule.id" :class="{ selected: selectedRuleId === rule.id }" @click="selectedRuleId = rule.id">
            <td>
              <span class="rule-name">{{ rule.label }}</span>
              <code>#{{ rules.indexOf(rule) + 1 }}</code>
            </td>
            <td>{{ ruleLanguageLabel(rule) }}</td>
            <td>{{ ruleScopeLabel(rule) }}</td>
            <td class="num">{{ rule.priority }}</td>
            <td><span class="pill preferred">{{ rule.preferred }}</span></td>
            <td>
              <span
                v-for="variant in rule.variants"
                :key="variant.text"
                class="variant-pill"
                :class="variant.status"
                :title="variant.note ?? ''"
              >{{ variant.text }}</span>
            </td>
          </tr>
        </tbody>
      </table>

      <article v-if="selectedRule" class="rule-detail">
        <h4>{{ selectedRule.label }} <code>{{ selectedRule.id }}</code></h4>
        <p class="muted small">{{ selectedRule.note ?? '无补充说明' }}</p>
        <p class="muted small">
          本章节里的命中：
          <button
            v-for="hit in ruleHits"
            :key="hit.key"
            class="link"
            @click="selectHit(hit)"
          >{{ hit.paragraphId }} #{{ hit.ordinal }} “{{ hit.text }}”（{{ KIND_LABELS[hit.kind] }}）</button>
          <span v-if="!ruleHits.length">暂无</span>
        </p>
        <p v-if="overlaps.length" class="muted small">
          与它同位置/同跨度出现过重叠的其他规则：
          <span v-for="other in overlaps" :key="other" class="variant-pill">{{ other }}</span>
        </p>
      </article>

      <div v-else class="muted small">
        点击任意规则行，可查看它在当前正文中的命中，以及与哪些规则发生过重叠。
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ruleLanguageLabel, ruleScopeLabel } from '../core/engine'
import type { Hit, TermRule } from '../core/types'
import { KIND_LABELS, SECTION_LABELS, SECTION_TYPES } from '../labels'
import { analysis, rules, selectHit } from '../state/store'

const language = ref<'all' | 'zh' | 'en'>('all')
const scope = ref<'all' | (typeof SECTION_TYPES)[number]>('all')
const selectedRuleId = ref<string | null>(null)

const visibleRules = computed<TermRule[]>(() =>
  rules.filter((rule) => {
    if (language.value !== 'all' && rule.language !== 'all' && rule.language !== language.value) {
      return false
    }
    if (scope.value !== 'all') {
      if (rule.sectionTypes !== 'all' && !rule.sectionTypes.includes(scope.value)) return false
    }
    return true
  }),
)

const selectedRule = computed(() =>
  selectedRuleId.value ? rules.find((rule) => rule.id === selectedRuleId.value) ?? null : null,
)

const ruleHits = computed<Hit[]>(() => {
  if (!selectedRule.value) return []
  return analysis.value.hits.filter((hit) => hit.ruleId === selectedRule.value!.id).slice(0, 12)
})

const overlaps = computed<string[]>(() => {
  if (!selectedRule.value) return []
  const others = new Set<string>()
  analysis.value.hits
    .filter((hit) => hit.ruleId === selectedRule.value!.id)
    .forEach((hit) => {
      hit.trace.forEach((entry) => {
        if (entry.ruleId !== selectedRule.value!.id) others.add(entry.ruleId)
      })
    })
  return [...others]
})
</script>
