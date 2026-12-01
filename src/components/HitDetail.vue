<template>
  <div class="hit-detail">
    <header class="detail-head">
      <div>
        <span class="detail-kicker">{{ sectionLabel }} · {{ paragraphTitle }}</span>
        <h3>
          “{{ hit.text }}”
          <span class="kind-pill" :class="hit.kind">{{ KIND_LABELS[hit.kind] }}</span>
        </h3>
      </div>
      <button class="icon" title="取消选择" @click="$emit('close')">×</button>
    </header>

    <div class="detail-scroll">
      <section class="detail-block">
        <h4>语境</h4>
        <p class="context">
          <span class="muted">…{{ hit.contextBefore }}</span
          ><mark :class="hit.kind">{{ hit.text }}</mark
          ><span class="muted">{{ hit.contextAfter }}…</span>
        </p>
        <p class="muted small">位置 {{ hit.start }}–{{ hit.end }} · 段落内第 {{ hit.ordinal }} 处</p>
      </section>

      <section class="detail-block">
        <h4>规则</h4>
        <dl class="kv">
          <dt>术语</dt>
          <dd>{{ hit.ruleLabel }} <code>{{ hit.ruleId }}</code></dd>
          <dt>首选写法</dt>
          <dd>{{ hit.rulePreferred }}</dd>
          <dt>命中写法</dt>
          <dd>{{ hit.variantText }}</dd>
          <dt>结论</dt>
          <dd>{{ KIND_LABELS[hit.kind] }}<span v-if="hit.kind === 'nested' && hit.nestedKind">（原本为 {{ KIND_LABELS[hit.nestedKind] }}）</span></dd>
          <dt v-if="hit.note">说明</dt>
          <dd v-if="hit.note" class="note-text">{{ hit.note }}</dd>
        </dl>
      </section>

      <section v-if="nestedHits.length" class="detail-block">
        <h4>内含的短词命中</h4>
        <p>这个长命中包含以下短术语；它们不单独批改，只随本命中一起变化。</p>
        <div class="nested-list">
          <button
            v-for="nested in nestedHits"
            :key="nested.key"
            class="foot-chip nested"
            @click="onSelect(nested)"
          >
            “{{ nested.text }}” {{ nested.ruleLabel }} · {{ KIND_LABELS[nested.kind] }}
          </button>
        </div>
      </section>

      <section v-if="hit.enclosing" class="detail-block">
        <h4>长词内嵌</h4>
        <p>
          这处命中落在更长的 <strong>“{{ hit.enclosing.text }}”</strong
          >（{{ hit.enclosing.start }}–{{ hit.enclosing.end }}）内部，因此不单独批改； 只随外层命中一起变化。
        </p>
      </section>

      <section v-if="hit.repeat" class="detail-block">
        <h4>重复出现的同一句</h4>
        <p>
          <span class="pill" :class="hit.repeat.role === 'origin' ? 'origin' : 'duplicate'">
            {{ hit.repeat.role === 'origin' ? '首次出现' : '重复副本' }}
          </span>
          该句在文档中出现 {{ hit.repeat.count }} 次，首次出现在
          <strong>{{ hit.repeat.originParagraphTitle }}</strong>
          （{{ hit.repeat.originParagraphId }}，位置 {{ hit.repeat.originStart }}–{{ hit.repeat.originEnd }}）。
          每处仍各自拥有独立决定。
        </p>
        <blockquote class="quote">{{ hit.repeat.sentence }}</blockquote>
      </section>

      <section class="detail-block">
        <h4>
          判定次序
          <span class="muted small">（同一段落内按“长度 → 优先级 → 适用范围 → 术语表顺序”）</span>
        </h4>
        <ol class="trace-list">
          <li
            v-for="entry in visibleTrace"
            :key="entry.candidateKey"
            :class="['trace-item', entry.verdict]"
          >
            <span class="trace-order">#{{ entry.order }}</span>
            <span class="trace-text">“{{ entry.matchedText }}”</span>
            <span class="trace-rule">{{ entry.ruleLabel }}</span>
            <span class="trace-meta">范围 {{ entry.sectionScope }} · 优先级 {{ entry.priority }}</span>
            <span class="trace-verdict">{{ verdictLabel(entry.verdict) }}</span>
            <span class="trace-reason">{{ entry.reason }}</span>
            <span
              v-if="entry.candidateKey === hit.key || entry.candidateKey === hit.enclosing?.key"
              class="trace-marker"
            >当前</span>
          </li>
        </ol>
      </section>

      <section class="detail-block" :class="{ disabled: !hit.actionable }">
        <h4>人工决定</h4>
        <div v-if="hit.actionable" class="decision-controls">
          <button
            class="choice"
            :class="{ active: decision?.action === 'keep' && decision.status === 'pending' }"
            @click="$emit('decide', 'keep', undefined)"
          >
            确认保留
          </button>
          <div class="replacement-choices">
            <span class="muted small">选择替代写法：</span>
            <button
              v-for="choice in hit.replacementChoices"
              :key="choice"
              :class="[
                'choice',
                {
                  active:
                    decision?.action === 'replace' &&
                    decision.status === 'pending' &&
                    decision.replacement === choice,
                },
              ]"
              @click="$emit('decide', 'replace', choice)"
            >
              {{ choice }}
            </button>
          </div>
        </div>
        <p v-else class="muted">
          {{
            hit.kind === 'preferred'
              ? '已符合首选写法，无需决定。'
              : hit.kind === 'parenthetical'
                ? '括号内特许简写，无需替换。'
                : '内嵌命中随外层命中处理，不单独建决定。'
          }}
        </p>

        <div v-if="decision" class="current-decision">
          <span class="pill" :class="decision.status">{{ statusLabel(decision.status) }}</span>
          <span>
            {{
              decision.action === 'keep'
                ? '保留原文'
                : `替换为“${decision.replacement}”`
            }}
          </span>
          <button class="link" @click="$emit('remove', decision.key)">撤销决定</button>
        </div>

        <div v-if="hit.kind === 'replace' || hit.kind === 'allowed'" class="demo-tools">
          <button class="ghost small" @click="$emit('simulate-edit', hit)">
            模拟附近被编辑
          </button>
          <span class="muted small">在命中附近插入占位文字，应用时会触发冲突提示。</span>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Decision, DecisionAction, Hit, HitTrace } from '../core/types'
import { KIND_LABELS, SECTION_LABELS, DECISION_STATUS_LABELS } from '../labels'

const props = defineProps<{
  hit: Hit
  decision: Decision | null
  paragraphText: string
  paragraphTitle: string
  trace: HitTrace[]
  nestedHits: Hit[]
  onSelect: (hit: Hit) => void
}>()

defineEmits<{
  close: []
  decide: [action: DecisionAction, replacement: string | undefined]
  remove: [key: string]
  'simulate-edit': [hit: Hit]
}>()

const sectionLabel = computed(() => SECTION_LABELS[props.hit.sectionType])

const visibleTrace = computed(() => props.trace.slice(0, 12))

function verdictLabel(verdict: HitTrace['verdict']): string {
  if (verdict === 'selected') return '胜出'
  if (verdict === 'nested') return '内嵌'
  return '落选'
}

function statusLabel(status: Decision['status']): string {
  return DECISION_STATUS_LABELS[status]
}
</script>
