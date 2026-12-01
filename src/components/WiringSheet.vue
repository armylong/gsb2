<script setup lang="ts">
import { computed } from 'vue'
import { store, wiringRows } from '../stores/arrange'
import AppIcon from './AppIcon.vue'

const grouped = computed(() =>
  store.state.zones.map((z) => ({
    zone: z,
    rows: wiringRows.value.filter((r) => r.zoneOrder === z.order),
  })),
)

const generatedAt = new Date().toLocaleString('zh-CN')

function print(): void {
  window.print()
}
</script>

<template>
  <div>
    <div class="sheet-toolbar no-print">
      <button class="btn" @click="store.setView('board')">
        <AppIcon name="board" :size="15" /> 返回安排表
      </button>
      <button class="btn" @click="store.exportCsv()">
        <AppIcon name="download" :size="15" /> 导出按区排序 CSV
      </button>
      <button class="btn btn-primary" @click="print()">
        <AppIcon name="print" :size="15" /> 打印 / 另存 PDF
      </button>
      <span class="spacer" />
      <span style="font-size:12.5px; color:var(--text-faint)">
        CSV 含分区顺序、范围、占用号码清单与备注，可用 Excel /  Numbers 打开
      </span>
    </div>

    <article class="wiring-sheet print-sheet">
      <header class="sheet-head">
        <h1>舞台灯具接线表（{{ store.state.show.label }}）</h1>
        <div class="sheet-meta">
          <span>生成时间：{{ generatedAt }}</span>
          <span>灯组 {{ wiringRows.length }} 组</span>
          <span>分区 {{ store.state.zones.length }} 个（号码按分区独立编号，同号可跨区）</span>
          <span v-if="store.state.savedAt">本地保存：{{ new Date(store.state.savedAt).toLocaleString('zh-CN') }}</span>
        </div>
      </header>

      <table class="sheet-table">
        <thead>
          <tr>
            <th>灯组编号</th>
            <th>灯组名称</th>
            <th>灯具规格</th>
            <th style="text-align:center">宽度</th>
            <th style="text-align:center">起始</th>
            <th style="text-align:center">结束</th>
            <th>占用号码</th>
            <th style="text-align:center">区间</th>
            <th style="text-align:center">锁定</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody v-for="grp in grouped" :key="grp.zone.id">
          <tr class="sheet-zone">
            <td colspan="10">
              {{ grp.zone.order }}. {{ grp.zone.name }}
              （允许号码 {{ grp.zone.min }}–{{ grp.zone.max }}） · {{ grp.rows.length }} 组
            </td>
          </tr>
          <tr v-for="r in grp.rows" :key="r.groupId" class="sheet-row">
            <td class="sheet-num">{{ r.groupId }}</td>
            <td><strong>{{ r.groupName }}</strong></td>
            <td>{{ r.specName }}</td>
            <td style="text-align:center" class="sheet-num">{{ r.width }}</td>
            <td style="text-align:center" class="sheet-num">{{ r.start }}</td>
            <td style="text-align:center" class="sheet-num">{{ r.end }}</td>
            <td class="sheet-num">{{ r.numbers }}</td>
            <td style="text-align:center" class="sheet-num">{{ r.range }}</td>
            <td style="text-align:center" :class="{ 'sheet-lock': r.locked === '是' }">{{ r.locked }}</td>
            <td>{{ r.note }}</td>
          </tr>
          <tr v-if="grp.rows.length === 0">
            <td colspan="10" style="text-align:center; color:#7a849c">本分区暂无灯组</td>
          </tr>
        </tbody>
      </table>

      <footer class="sheet-foot">
        <span>舞台灯具虚拟接线表 · 纯前端安排页生成（不连接舞台设备）</span>
        <span>排序：分区顺序 → 起始号码 → 灯组编号</span>
      </footer>
    </article>
  </div>
</template>
