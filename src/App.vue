<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useStore } from './store/useStore'
import SortColumn from './components/SortColumn.vue'
import DiffPanel from './components/DiffPanel.vue'
import RuleEditor from './components/RuleEditor.vue'
import RelationPanel from './components/RelationPanel.vue'
import ItemEditor from './components/ItemEditor.vue'
import VersionPanel from './components/VersionPanel.vue'
import CounterExample from './components/CounterExample.vue'
import type { CompareMode, PriorityRule } from './domain/types'

// reactive 包裹后, store 内各 ref 在模板里自动解包, config 本身就是 reactive 对象
const store = reactive(useStore())
const tab = ref<'sort' | 'items' | 'rules' | 'versions'>('sort')

const codeOptions = computed(() => store.items.map((it) => it.code))

const constrainedCodes = computed(() => {
  const check = store.relationCheck
  if (!check.constrainedOrder) return []
  const byId = new Map(store.items.map((it) => [it.id, it.code]))
  return check.constrainedOrder.map((id) => byId.get(id) ?? id)
})

function patchItem(id: string, patch: { code?: string; label?: string }) {
  store.updateItem(id, patch)
}

function replaceRule(rule: PriorityRule) {
  const idx = store.config.rules.findIndex((r) => r.id === rule.id)
  if (idx >= 0) store.config.rules[idx] = rule
}

function setLeftMode(mode: CompareMode) {
  store.config.left = mode
}

function setRightMode(mode: CompareMode) {
  store.config.right = mode
}

function setDiffMode(mode: CompareMode) {
  store.diffMode = mode
}
</script>

<template>
  <h1>编号排序校验台</h1>
  <p class="subtitle">
    同一批自编编号, 按字面 / 数字片段 / 自定优先词排出两列, 查看每项位移、两项首次分歧、关系矛盾与版本快照。
  </p>

  <div class="tabs">
    <button class="tab-btn" :class="{ active: tab === 'sort' }" @click="tab = 'sort'">两列排序与分歧</button>
    <button class="tab-btn" :class="{ active: tab === 'items' }" @click="tab = 'items'">素材维护</button>
    <button class="tab-btn" :class="{ active: tab === 'rules' }" @click="tab = 'rules'">规则与关系</button>
    <button class="tab-btn" :class="{ active: tab === 'versions' }" @click="tab = 'versions'">版本与导出</button>
    <button class="small" style="margin-left: auto" @click="store.resetAll()">恢复内置演示数据</button>
  </div>

  <template v-if="tab === 'sort'">
    <div class="grid-2">
      <SortColumn
        title="左列"
        :mode="store.config.left"
        :ranked="store.leftSort.ranked"
        :position-by-id="store.leftSort.positionById"
        :selected-ids="store.selectedIds"
        @toggle="store.toggleSelect"
        @mode="setLeftMode"
      />
      <SortColumn
        title="右列"
        :mode="store.config.right"
        :ranked="store.rightSort.ranked"
        :position-by-id="store.rightSort.positionById"
        :selected-ids="store.selectedIds"
        @toggle="store.toggleSelect"
        @mode="setRightMode"
      />
    </div>

    <div class="grid-2">
      <DiffPanel
        :diff="store.diff"
        :selected-count="store.selectedIds.length"
        :mode="store.diffMode"
        @mode="setDiffMode"
      />
      <div class="panel">
        <h2>关系约束下的次序(无矛盾时)</h2>
        <p class="muted" style="font-size: 12px; margin-top: 0">
          以右列为基准做拓扑排序, 满足全部人工关系; 无关节点保持右列次序。
        </p>
        <div v-if="store.relationCheck.hasCycle" class="cycle-box">
          当前关系存在矛盾环, 约束序不可用, 两列试算排序保持原样。最短环:
          <span class="code-mono">{{
            store.relationCheck.shortestCycle.join(' → ') + ' → ' + store.relationCheck.shortestCycle[0]
          }}</span>
        </div>
        <ol v-else-if="constrainedCodes.length" style="margin: 0; padding-left: 22px">
          <li v-for="code in constrainedCodes" :key="code" class="code-mono" style="padding: 3px 0">{{ code }}</li>
        </ol>
        <p v-else class="muted">暂无条目。</p>
      </div>
    </div>

    <CounterExample :tie-policy="store.config.tiePolicy" />
  </template>

  <template v-else-if="tab === 'items'">
    <ItemEditor
      :items="store.items"
      @add="store.addItem"
      @update="patchItem"
      @remove="store.removeItem"
    />
    <CounterExample :tie-policy="store.config.tiePolicy" />
  </template>

  <template v-else-if="tab === 'rules'">
    <div class="grid-2">
      <RuleEditor
        :rules="store.config.rules"
        :tie-policy="store.config.tiePolicy"
        @add="store.addRule"
        @remove="store.removeRule"
        @update="replaceRule"
        @tie="store.setTiePolicy"
      />
      <RelationPanel
        :relations="store.relations"
        :check="store.relationCheck"
        :code-options="codeOptions"
        @add="store.addRelation"
        @remove="store.removeRelation"
      />
    </div>
  </template>

  <template v-else>
    <VersionPanel
      :views="store.pinnedViews"
      @pin="store.pinCurrent"
      @remove="store.removePinned"
      @export="store.exportMarkdown"
    />
  </template>
</template>
