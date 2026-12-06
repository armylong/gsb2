<script setup lang="ts">
import { computed } from 'vue'
import { clearBaseline, computeChanges, freezeBaseline, state, type ChangeItem } from '../store'

const changes = computed<ChangeItem[]>(() => {
  void state.visVersion
  return computeChanges()
})

const gained = computed(() => changes.value.filter((c) => c.kind === 'gained'))
const lost = computed(() => changes.value.filter((c) => c.kind === 'lost'))

function jump(c: ChangeItem): void {
  state.selectedSeatId = c.seatId
  state.selectedTargetId = c.targetId
}
</script>

<template>
  <div class="panel">
    <h2>冻结对比(挪动布景看影响)</h2>
    <div class="btns">
      <button v-if="!state.baseline" @click="freezeBaseline">冻结当前布景位置</button>
      <template v-else>
        <button @click="freezeBaseline">把当前位置设为新基准</button>
        <button class="warn" @click="clearBaseline">取消冻结</button>
      </template>
    </div>
    <template v-if="state.baseline">
      <div class="small">平面图上虚线为冻结时位置。挪动布景后这里列出判断发生变化的座位。</div>
      <div v-if="!changes.length" class="small">暂无座位判断变化。</div>
      <div v-if="gained.length">
        <h3>得益(原来被挡 → 现在可见)</h3>
        <span v-for="(c, i) in gained" :key="i" class="tag ok" @click="jump(c)">
          {{ c.seatLabel }} · {{ c.targetName }}(原被{{ c.before.blockerName }}挡)
        </span>
      </div>
      <div v-if="lost.length">
        <h3>变差(原来可见 → 现在被挡)</h3>
        <span v-for="(c, i) in lost" :key="i" class="tag bad" @click="jump(c)">
          {{ c.seatLabel }} · {{ c.targetName }}(现被{{ c.now.blockerName }}挡)
        </span>
      </div>
    </template>
    <div v-else class="small">先冻结一版布景位置, 再拖动布景, 即可看出哪些座位得益、哪些被新挡住。点变化项跳到对应视线与遮挡点。</div>
  </div>
</template>

<style scoped>
.btns { display: flex; gap: 6px; margin-bottom: 6px; }
.tag {
  display: inline-block;
  font-size: 11px;
  border-radius: 4px;
  padding: 1px 6px;
  margin: 1px 2px;
  cursor: pointer;
}
.tag.ok { background: #e2efe2; color: #2f6f4f; }
.tag.bad { background: #f6e3e0; color: #a03a2a; }
</style>
