<script setup lang="ts">
import { computed } from 'vue'
import { EDGE_NAMES, ML_PER_CM, type EdgeId, type Hit } from '../physics/geometry'
import { lab, actions } from '../store/lab'

const EDGE_ORDER: EdgeId[] = ['left', 'right', 'bottom', 'top']

const rows = computed(() =>
  EDGE_ORDER.map((id) => lab.scene.edgeRows.find((r) => r.edge === id)!),
)

const selectedHit = computed<Hit | null>(
  () => lab.scene.hits.find((h) => h.id === lab.selectedHitId) ?? null,
)

function readingOf(rowEdge: EdgeId, hit: Hit) {
  return hit.readings.find((r) => r.edge === rowEdge) ?? null
}

function rowSelected(rowEdge: EdgeId): boolean {
  const h = selectedHit.value
  return !!h && h.edges.includes(rowEdge)
}

/** 左右两壁读数均值 → 学生最常用的“平均读水”推算 */
const sideAverage = computed(() => {
  const leftRow = lab.scene.edgeRows.find((r) => r.edge === 'left')
  const rightRow = lab.scene.edgeRows.find((r) => r.edge === 'right')
  const lr = leftRow?.hits[0]?.readings.find((r) => r.edge === 'left')
  const rr = rightRow?.hits[0]?.readings.find((r) => r.edge === 'right')
  if (!lr || !rr) return null
  const avg = (lr.alongCm + rr.alongCm) / 2
  return {
    left: lr.alongCm,
    right: rr.alongCm,
    avg,
    naiveMl: avg * ML_PER_CM(lab.preset),
    trueMl: lab.scene.V,
  }
})

const balanceOk = computed(() => Math.abs(lab.V + lab.lost - lab.pourMl) < 0.15)
</script>

<template>
  <section class="card" aria-label="体积与刻度读数">
    <div class="card-head">
      <h2 class="card-title"><span class="idx">2</span>结果与各边交点读数</h2>
      <span class="card-hint">数值由截面几何实时计算，与缩放无关</span>
    </div>

    <div class="result-grid">
      <div class="stat-box stat-water">
        <div class="stat-label">💧 盒内实际体积</div>
        <div>
          <span class="stat-value num">{{ lab.scene.V.toFixed(1) }}</span><span class="stat-unit">mL</span>
        </div>
        <div class="stat-sub num">截面积 {{ lab.scene.area.toFixed(2) }} cm² × 深 {{ lab.preset.D }} cm</div>
      </div>
      <div class="stat-box stat-lost">
        <div class="stat-label">📤 累计流失量</div>
        <div>
          <span class="stat-value num">{{ lab.lost.toFixed(1) }}</span><span class="stat-unit">mL</span>
        </div>
        <div class="stat-sub">本次倒入 {{ lab.pourMl }} mL ·
          <span :class="balanceOk ? 'ok' : 'warn'" style="font-weight: 800">
            留存+流失 = {{ (lab.V + lab.lost).toFixed(1) }}
          </span>
        </div>
      </div>
    </div>

    <div class="compare-line">
      <template v-if="sideAverage">
        左右壁刻度：<b class="num">左 {{ sideAverage.left.toFixed(2) }} cm</b> /
        <b class="num">右 {{ sideAverage.right.toFixed(2) }} cm</b>，
        均值 <b class="num">{{ sideAverage.avg.toFixed(2) }} cm</b>
        → 直读约 <b class="num">{{ sideAverage.naiveMl.toFixed(0) }} mL</b>；
        几何真值 <b class="num">{{ sideAverage.trueMl.toFixed(1) }} mL</b>。
        <span v-if="Math.abs(sideAverage.naiveMl - sideAverage.trueMl) < 1.5" class="ok">
          ✓ 两交点都在竖壁上，梯形均值恰好守恒
        </span>
        <span v-else class="warn">⚠ 该姿态下均值读数偏离真值</span>
      </template>
      <template v-else>
        <span class="warn">⚠ 液面已离开至少一侧竖壁，“左右读数取平均”不再适用；请直接核对下表中实际相交的边。</span>
      </template>
    </div>

    <table class="read-table" style="margin-top: 12px">
      <thead>
        <tr>
          <th>盒边（刻度）</th>
          <th>交点读数</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in rows"
          :key="row.edge"
          class="read-row"
          :class="{ selected: rowSelected(row.edge) }"
          @click="row.hits[0] && actions.selectHit(row.hits[0].id)"
        >
          <td>
            <span class="edge-tag">
              <span class="edge-dot" :class="{ missing: row.status === 'missing' }"></span>
              {{ EDGE_NAMES[row.edge] }}
            </span>
          </td>
          <td>
            <template v-if="row.status === 'hit'">
              <div v-for="h in row.hits" :key="h.id" style="display: flex; flex-direction: column; gap: 1px">
                <span class="read-val">
                  {{ readingOf(row.edge, h)?.alongCm.toFixed(2) }} cm
                  <span v-if="row.edge === 'left' || row.edge === 'right'" class="ml">
                    · {{ readingOf(row.edge, h)?.volumeMl.toFixed(1) }} mL
                  </span>
                </span>
              </div>
            </template>
            <span v-else class="card-hint">—</span>
          </td>
          <td>
            <span
              class="status-pill"
              :class="row.hits.some((h) => h.corners.length) ? 'corner' : row.status === 'hit' ? 'hit' : 'missing'"
            >
              <template v-if="row.status === 'missing'">无交点</template>
              <template v-else-if="row.hits.some((h) => h.corners.length)">
                角点 {{ row.hits.flatMap((h) => h.corners).join('/') }}
              </template>
              <template v-else>有交点</template>
            </span>
          </td>
        </tr>
      </tbody>
    </table>

    <div v-if="selectedHit" class="selected-detail">
      <div class="sd-title">
        <span>已选交点 {{ selectedHit.chip }}（盒内坐标 x={{ selectedHit.point.x.toFixed(2) }}, y={{ selectedHit.point.y.toFixed(2) }}）</span>
        <button class="btn btn-ghost btn-sm" @click="actions.selectHit(null)">取消选择</button>
      </div>
      <div v-for="r in selectedHit.readings" :key="r.edge" style="margin-bottom: 3px">
        📏 {{ EDGE_NAMES[r.edge] }}读数 <b class="num">{{ r.alongCm.toFixed(3) }} cm</b>
        <template v-if="r.edge === 'left' || r.edge === 'right'">
          （壁面标定 <b class="num">{{ r.volumeMl.toFixed(2) }} mL</b>）
        </template>
        ；最近主刻度 <b class="num">{{ r.nearestMajor.cm }} cm</b>
        （{{ Math.round(r.nearestMajor.ml) }} mL），间距偏差 {{ r.nearestMajor.gap.toFixed(2) }} cm
      </div>
      <div v-if="selectedHit.corners.length">
        🔺 该点是盒角 {{ selectedHit.corners.map((c) => c).join('、') }}，同时属于
        {{ selectedHit.edges.map((e) => EDGE_NAMES[e]).join('与') }}——两条边的刻度在同一位置汇合。
      </div>
    </div>
    <div v-else class="selected-detail" style="border-color: var(--line); background: #f8fafc">
      👆 点击图中液面与盒边的蓝色交点（或上表任意一行），可在此核对该点在对应刻度上的精确读数。
    </div>

    <div class="topo-notes">
      <div
        v-for="(note, i) in lab.scene.topology.notes"
        :key="i"
        class="topo-note"
        :class="{ warn: note.includes('角点') || note.includes('离开') || note.includes('重合') }"
      >
        <span>{{ note }}</span>
      </div>
      <div v-if="lab.mode === 'open' && lab.scene.spillActive" class="topo-note warn">
        开口模式：液面正经过开口最低沿，超出该姿态持水上限的水正在流失（见画布上的琥珀色出水点与水滴）。
      </div>
    </div>
  </section>
</template>
