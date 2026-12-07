<script setup lang="ts">
import type { PriorityRule, RuleKind, TiePolicy } from '../domain/types'

defineProps<{
  rules: PriorityRule[]
  tiePolicy: TiePolicy
}>()

const emit = defineEmits<{
  (e: 'add', kind: RuleKind): void
  (e: 'remove', id: string): void
  (e: 'update', rule: PriorityRule): void
  (e: 'tie', policy: TiePolicy): void
}>()

const kindOptions: { value: RuleKind; label: string; hint: string }[] = [
  { value: 'prefix', label: '前缀匹配', hint: '编号以该字面开头, 如 R附' },
  { value: 'suffix', label: '后缀匹配', hint: '编号以该字面结尾, 如 修订' },
  { value: 'exact', label: '精确相等', hint: '编号与字面完全一致' },
  { value: 'missing-number', label: '缺号条目', hint: '编号里一个数字都没有的条目' }
]

function kindLabel(kind: RuleKind): string {
  return kindOptions.find((k) => k.value === kind)?.label ?? kind
}
</script>

<template>
  <div class="panel">
    <h2>自定优先词规则</h2>
    <p class="muted" style="font-size: 12px; margin-top: 0">
      规则自上而下匹配, 数字越小越靠前; 未命中任何规则的条目默认级别 1000。改完规则两列排序与分歧解释会同步刷新。
    </p>

    <div v-for="rule in rules" :key="rule.id" class="rule-card">
      <div class="row">
        <select
          :value="rule.kind"
          @change="emit('update', { ...rule, kind: ($event.target as HTMLSelectElement).value as RuleKind })"
        >
          <option v-for="k in kindOptions" :key="k.value" :value="k.value">{{ k.label }}</option>
        </select>
        <input
          v-if="rule.kind !== 'missing-number'"
          :value="rule.pattern"
          :placeholder="kindOptions.find((k) => k.value === rule.kind)?.hint"
          @input="emit('update', { ...rule, pattern: ($event.target as HTMLInputElement).value })"
        />
        <span v-else class="muted">（无需填写匹配字面）</span>
        <label class="field" style="width: 110px">
          优先级别
          <input
            type="number"
            :value="rule.rank"
            min="1"
            max="999"
            @input="emit('update', { ...rule, rank: Number(($event.target as HTMLInputElement).value) })"
          />
        </label>
        <button class="danger small" @click="emit('remove', rule.id)">删除</button>
      </div>
      <p class="muted" style="font-size: 12px; margin: 6px 0 0">{{ kindLabel(rule.kind) }}</p>
    </div>

    <div class="row" style="margin: 10px 0">
      <button v-for="k in kindOptions" :key="k.value" class="small" @click="emit('add', k.value)">
        + {{ k.label }}
      </button>
    </div>

    <h3>等值时怎么办</h3>
    <div class="row">
      <label class="row" style="flex-direction: row; gap: 6px">
        <input type="radio" :checked="tiePolicy === 'stable'" @change="emit('tie', 'stable')" />
        保持原录入顺序(stable)
      </label>
      <label class="row" style="flex-direction: row; gap: 6px">
        <input type="radio" :checked="tiePolicy === 'continue'" @change="emit('tie', 'continue')" />
        继续比后面的片段(continue)
      </label>
    </div>
  </div>
</template>
