<script setup lang="ts">
import { computed, ref } from 'vue'
import { lab, lockReference, getReferenceConfig } from '../state/lab'
import { paneReports } from '../cascade/verify'
import PreviewPane from '../components/PreviewPane.vue'
import RuleGroupBoard from '../components/RuleGroupBoard.vue'
import CompareTable from '../components/CompareTable.vue'

const hoverA = ref<string | null>(null)
const hoverB = ref<string | null>(null)

const configA = computed(() => getReferenceConfig())

const lockedTimeText = computed(() => {
  if (!lab.lockedAt) return '当前为默认痛点配置快照（尚未手动锁定）'
  const d = new Date(lab.lockedAt)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `锁定于 ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} 的配置快照`
})

const reportA = computed(() => paneReports['compare-a']?.[lab.compareSelectedId])
const reportB = computed(() => paneReports['compare-b']?.[lab.compareSelectedId])

function relock(): void {
  lockReference()
}
</script>

<template>
  <div class="compare-view">
    <div class="compare-banner panel">
      <div class="cb-text">
        <h2>🔒 双栏对照：锁一个参照，在另一边换层顺序</h2>
        <p>
          A 栏是锁定的配置快照（开关与组顺序冻结）；B 栏与练习台共用同一份实时配置，可直接开关组、拖动换序。
          两栏使用<b>同一棵嵌套结构树</b>，选中节点与「激活 / 展开」状态双向同步，逐属性比较前景、底色、边线。
        </p>
      </div>
      <div class="cb-actions">
        <button type="button" class="btn btn-primary" @click="relock">📌 把 B 当前配置锁定为 A 参照</button>
        <span class="cb-lock-time">{{ lockedTimeText }}</span>
      </div>
    </div>

    <div class="compare-grid">
      <!-- A 参照 -->
      <section class="compare-col compare-col-a panel">
        <header class="col-head col-head-a">
          <div class="col-title">
            <span class="col-badge badge-a">A · 参照（锁定）</span>
            <h3>快照预览</h3>
          </div>
          <span class="col-sync">点击任一层，两侧同步选中</span>
        </header>
        <PreviewPane
          pane-id="compare-a"
          :config="configA"
          :selected-id="lab.compareSelectedId"
          :states="lab.states"
          :hovered-id="hoverA"
          @select="(id) => (lab.compareSelectedId = id)"
          @hover-change="(id) => (hoverA = id)"
        />
        <div class="snapshot-order">
          <h4>A 的组顺序（冻结）</h4>
          <ol>
            <li v-for="(g, i) in configA.groups" :key="g.id" :class="{ 'snap-off': !g.enabled }">
              <span class="snap-index">{{ i + 1 }}</span>
              <span class="snap-title">{{ g.title }}</span>
              <span class="snap-state">{{ g.enabled ? `${g.rules.filter((r) => r.enabled).length} 条规则` : '整组关闭' }}</span>
            </li>
          </ol>
        </div>
      </section>

      <!-- B 实时 -->
      <section class="compare-col compare-col-b panel">
        <header class="col-head col-head-b">
          <div class="col-title">
            <span class="col-badge badge-b">B · 实时试验（可换序）</span>
            <h3>换组顺序 / 开关规则</h3>
          </div>
          <span class="col-sync">与「练习台」是同一份配置</span>
        </header>
        <PreviewPane
          pane-id="compare-b"
          :config="lab.config"
          :selected-id="lab.compareSelectedId"
          :states="lab.states"
          :hovered-id="hoverB"
          @select="(id) => (lab.compareSelectedId = id)"
          @hover-change="(id) => (hoverB = id)"
        />
        <div class="compare-board">
          <RuleGroupBoard
            :config="lab.config"
            :selected-id="lab.compareSelectedId"
            :states="lab.states"
            :hovered-id="hoverB"
          />
        </div>
      </section>
    </div>

    <CompareTable
      :node-id="lab.compareSelectedId"
      :config-a="configA"
      :config-b="lab.config"
      :states="lab.states"
      :hovered-a="hoverA"
      :hovered-b="hoverB"
      :report-a="reportA"
      :report-b="reportB"
    />
  </div>
</template>

<style>
.compare-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.compare-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 16px 18px;
  flex-wrap: wrap;
}
.cb-text h2 {
  font-size: 17px;
  font-weight: 900;
  margin-bottom: 5px;
}
.cb-text p {
  font-size: 12.5px;
  color: var(--ink-3);
  max-width: 820px;
  line-height: 1.7;
}
.cb-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}
.cb-lock-time {
  font-size: 11.5px;
  color: var(--ink-3);
}
.compare-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.compare-col {
  padding: 14px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.col-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.col-title h3 {
  font-size: 15px;
  font-weight: 900;
}
.col-badge {
  font-size: 11px;
  font-weight: 900;
  padding: 4px 10px;
  border-radius: 999px;
}
.badge-a {
  background: #f1f5f9;
  color: var(--ink-2);
  border: 1px solid var(--line-strong);
}
.badge-b {
  background: var(--accent-soft);
  color: var(--accent-ink);
  border: 1px solid #c7d2fe;
}
.col-sync {
  font-size: 11.5px;
  color: var(--ink-3);
}
.snapshot-order {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px 12px;
  background: var(--panel-2);
}
.snapshot-order h4 {
  font-size: 12px;
  font-weight: 900;
  color: var(--ink-2);
  margin-bottom: 7px;
}
.snapshot-order ol {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.snapshot-order li {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  padding: 5px 8px;
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 7px;
}
.snapshot-order li.snap-off {
  opacity: 0.55;
}
.snap-index {
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 800;
  background: #e2e8f0;
  color: var(--ink-2);
  border-radius: 5px;
  padding: 1px 6px;
}
.snap-title {
  font-weight: 700;
  color: var(--ink);
}
.snap-state {
  margin-left: auto;
  font-size: 11px;
  color: var(--ink-3);
}
.compare-board {
  max-height: 720px;
  overflow-y: auto;
  padding-right: 2px;
}
@media (max-width: 1280px) {
  .compare-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .compare-board {
    max-height: none;
  }
}
</style>
