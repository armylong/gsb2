<script setup lang="ts">
import { computed, ref } from 'vue'
import { auditDesk, clearLogs, logKindLabel, useDesk, type LogTone, type PageId } from '../stores/useDesk'

const props = defineProps<{ pageId: PageId; title?: string }>()
const desk = useDesk(props.pageId)

type FilterKey = 'all' | 'stamp' | 'pick' | 'issue'
const filter = ref<FilterKey>('all')

const filters: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'stamp', label: '盖章' },
  { key: 'pick', label: '选章' },
  { key: 'issue', label: '中止/抑制' },
]

const visibleLogs = computed(() => {
  if (filter.value === 'all') return desk.logs
  if (filter.value === 'stamp') return desk.logs.filter((l) => l.tone === 'stamp')
  if (filter.value === 'pick') return desk.logs.filter((l) => l.kind.startsWith('pick') || l.kind === 'longpress-open')
  return desk.logs.filter((l) => l.tone === 'cancel' || l.kind === 'click-suppressed')
})

const audit = computed(() => auditDesk(desk))

const toneClass: Record<LogTone, string> = {
  stamp: 'log-badge--stamp',
  pick: 'log-badge--pick',
  cancel: 'log-badge--cancel',
  trace: 'log-badge--trace',
  action: 'log-badge--action',
  repro: 'log-badge--repro',
}

function formatTime(at: number): string {
  const d = new Date(at)
  const p = (n: number, l = 2) => String(n).padStart(l, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

const terminalCount = computed(() => ({
  stamps: desk.logs.filter((l) => l.kind === 'tap-stamp').length,
  picks: desk.logs.filter((l) => l.kind.startsWith('pick-')).length,
  cancels: desk.logs.filter((l) => l.kind === 'cancel-pick' || l.kind === 'abort-gesture').length,
  suppressed: desk.logs.filter((l) => l.kind === 'click-suppressed').length,
}))
</script>

<template>
  <section class="log-card" data-testid="operation-log">
    <header class="log-card__head">
      <div>
        <h2 class="log-card__title">{{ title ?? '操作记录（每次最终触发哪项）' }}</h2>
        <div class="log-card__stats">
          <span class="stat stat--stamp">盖章 {{ terminalCount.stamps }}</span>
          <span class="stat stat--pick">选章 {{ terminalCount.picks }}</span>
          <span class="stat stat--cancel">中止/取消 {{ terminalCount.cancels }}</span>
          <span class="stat stat--suppressed" title="长按手势尾巴上被吞掉的兼容 click 次数">吞掉双触发 {{ terminalCount.suppressed }}</span>
        </div>
      </div>
      <button type="button" class="log-card__clear" @click="clearLogs(desk)">清空记录</button>
    </header>

    <div class="audit-bar" :class="audit.ok ? 'audit-bar--ok' : 'audit-bar--bad'" data-testid="audit-bar">
      <template v-if="audit.ok">
        <span class="audit-bar__icon" aria-hidden="true">✓</span>
        <span>对账正常：纸上 {{ audit.activeStamps }} 枚在场印章，与 {{ audit.stampLogs }} 条盖章记录一一对应</span>
      </template>
      <template v-else>
        <span class="audit-bar__icon" aria-hidden="true">!</span>
        <span>对账发现 {{ audit.problems.length }} 个问题：{{ audit.problems.join('；') }}</span>
      </template>
    </div>

    <div class="log-filters" role="tablist" aria-label="记录过滤">
      <button
        v-for="f in filters"
        :key="f.key"
        type="button"
        role="tab"
        :aria-selected="filter === f.key"
        class="log-filter"
        :class="{ 'log-filter--active': filter === f.key }"
        @click="filter = f.key"
      >
        {{ f.label }}
      </button>
    </div>

    <ol class="log-list" aria-live="polite">
      <li v-if="visibleLogs.length === 0" class="log-empty">
        还没有记录。去按一下盖章按钮，或长按试试选章。
      </li>
      <li
        v-for="l in visibleLogs"
        :key="l.id"
        class="log-entry"
        :data-log-id="l.id"
        :data-kind="l.kind"
        :data-stamp-id="l.stampId ?? ''"
        :data-gesture-id="l.gestureId ?? ''"
      >
        <div class="log-entry__top">
          <span class="log-badge" :class="toneClass[l.tone]">{{ logKindLabel(l.kind) }}</span>
          <span class="log-entry__station">{{ l.stationLabel }}</span>
          <span class="log-entry__time">{{ formatTime(l.at) }}</span>
        </div>
        <p class="log-entry__msg">{{ l.message }}</p>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.log-card {
  background: #fffdf7;
  border: 1px solid #e0cdb2;
  border-radius: 20px;
  padding: 16px;
  box-shadow: 0 10px 30px rgba(80, 55, 30, 0.1);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.log-card__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.log-card__title {
  margin: 0;
  font-size: 17px;
  font-weight: 900;
  color: #4a2f22;
  letter-spacing: 0.06em;
}

.log-card__stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.stat {
  font-size: 11.5px;
  font-weight: 700;
  padding: 3px 9px;
  border-radius: 999px;
  background: #f4ead9;
  color: #7a5236;
  border: 1px solid #e6d6bd;
}

.stat--stamp { color: #922b21; background: #fdecea; border-color: #f5c6c0; }
.stat--pick { color: #1f618d; background: #eaf2f8; border-color: #c4dbee; }
.stat--cancel { color: #7e5109; background: #fef5e7; border-color: #f5d9a8; }
.stat--suppressed { color: #6c3483; background: #f4ecf7; border-color: #d7bde2; }

.log-card__clear {
  flex: none;
  font: inherit;
  font-size: 12.5px;
  font-weight: 700;
  padding: 7px 12px;
  border-radius: 10px;
  border: 1.5px solid #d9c3a8;
  background: #f7eddc;
  color: #7a5236;
  cursor: pointer;
}

.log-card__clear:hover { background: #efdfc6; }

.audit-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 12px;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.45;
}

.audit-bar--ok {
  background: #eaf7ef;
  border: 1px solid #b7e0c6;
  color: #1e7a46;
}

.audit-bar--bad {
  background: #fdecea;
  border: 1px solid #f5c6c0;
  color: #a93226;
}

.audit-bar__icon {
  flex: none;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: currentColor;
  color: #fff;
  font-size: 12px;
  font-weight: 900;
}

.audit-bar--ok .audit-bar__icon { background: #1e8449; }
.audit-bar--bad .audit-bar__icon { background: #c0392b; }

.log-filters {
  display: flex;
  gap: 6px;
  margin: 12px 0 8px;
  flex-wrap: wrap;
}

.log-filter {
  font: inherit;
  font-size: 12.5px;
  font-weight: 700;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1.5px solid #e0cdb2;
  background: #fff;
  color: #8a6a4c;
  cursor: pointer;
}

.log-filter--active {
  background: #6f4430;
  border-color: #6f4430;
  color: #fff8ec;
}

.log-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  max-height: 520px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 4px;
}

.log-entry {
  border: 1px solid #eee0cb;
  border-radius: 12px;
  padding: 9px 12px;
  background: #fffaf0;
}

.log-entry__top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.log-badge {
  flex: none;
  font-size: 11px;
  font-weight: 800;
  padding: 2.5px 9px;
  border-radius: 999px;
  letter-spacing: 0.04em;
}

.log-badge--stamp { background: #c0392b; color: #fff; }
.log-badge--pick { background: #1f618d; color: #fff; }
.log-badge--cancel { background: #b9770e; color: #fff; }
.log-badge--trace { background: #e8dcc8; color: #6f5436; }
.log-badge--action { background: #6f4430; color: #fff; }
.log-badge--repro { background: #6c3483; color: #fff; }

.log-entry__station {
  font-size: 12px;
  font-weight: 800;
  color: #4a2f22;
}

.log-entry__time {
  margin-left: auto;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: #a08464;
}

.log-entry__msg {
  margin: 5px 0 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: #5d4433;
  word-break: break-word;
}

.log-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 13px;
  color: #a08464;
}

@media (max-width: 640px) {
  .log-list { max-height: 420px; }
}
</style>
