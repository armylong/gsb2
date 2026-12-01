<script setup lang="ts">
import { computed } from 'vue'
import { CLOSURES } from '../lib/graph'
import type { RouteStep } from '../lib/types'
import {
  compareMode,
  displayPlan,
  displaySteps,
  frozenLegs,
  frozenPrefix,
  effectiveConditions,
  graph,
  nodeName,
  planA,
  planB,
  startId,
  stepKeySet,
  stops,
  toggleStop,
  trial,
  trialActive,
} from '../state'

interface MapSegment {
  key: string
  edgeId: string
  street: string
  x1: number
  y1: number
  x2: number
  y2: number
  kind: 'route' | 'frozen' | 'trial' | 'ghost' | 'common' | 'only-a' | 'only-b'
  offset: number
  label: string
}

const nodePos = new Map(graph.nodes.map((n) => [n.id, n]))

function coord(id: string): { x: number; y: number } {
  const node = nodePos.get(id)
  return node ? { x: node.x, y: node.y } : { x: 0, y: 0 }
}

function offsetPoint(
  from: string,
  to: string,
  offset: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const a = coord(from)
  const b = coord(to)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy) || 1
  const px = (-dy / len) * offset
  const py = (dx / len) * offset
  return { x1: a.x + px, y1: a.y + py, x2: b.x + px, y2: b.y + py }
}

function midPoint(from: string, to: string, t: number, perp: number) {
  const a = coord(from)
  const b = coord(to)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy) || 1
  return {
    x: a.x + dx * t + (-dy / len) * perp,
    y: a.y + dy * t + (dx / len) * perp,
  }
}

function makeSegment(step: RouteStep, kind: MapSegment['kind'], offset: number): MapSegment {
  const p = offsetPoint(step.from, step.to, offset)
  const names = nodeName.value
  return {
    key: `${kind}|${step.edgeId}|${step.forward ? 'f' : 'b'}|${step.from}->${step.to}`,
    edgeId: step.edgeId,
    street: step.street,
    ...p,
    kind,
    offset,
    label: `${step.street}: ${names.get(step.from) ?? step.from} → ${names.get(step.to) ?? step.to}`,
  }
}

function unionSteps(): Map<string, { step: RouteStep; inA: boolean; inB: boolean }> {
  const map = new Map<string, { step: RouteStep; inA: boolean; inB: boolean }>()
  const add = (legs: import('../lib/types').LegResult[], side: 'A' | 'B') => {
    for (const leg of legs) {
      for (const step of leg.stepsList) {
        const key = `${step.edgeId}|${step.forward ? 'f' : 'b'}`
        const entry = map.get(key)
        if (entry) {
          if (side === 'A') entry.inA = true
          else entry.inB = true
        } else {
          map.set(key, { step, inA: side === 'A', inB: side === 'B' })
        }
      }
    }
  }
  add([...frozenLegs.value, ...planA.value.legs], 'A')
  add([...frozenLegs.value, ...planB.value.legs], 'B')
  return map
}

const compareActive = computed(() => compareMode.value && !trialActive.value)

const frozenKeys = computed(() => stepKeySet(frozenLegs.value))

const segments = computed<MapSegment[]>(() => {
  if (compareActive.value) {
    const out: MapSegment[] = []
    for (const { step, inA, inB } of unionSteps().values()) {
      if (inA && inB) {
        out.push(makeSegment(step, 'common', 0))
      } else if (inA) {
        out.push(makeSegment(step, 'only-a', -0.75))
      } else {
        out.push(makeSegment(step, 'only-b', 0.75))
      }
    }
    return out
  }

  const out: MapSegment[] = []
  const frozen = new Set(frozenKeys.value)
  const addSteps = (steps: RouteStep[], kind: MapSegment['kind']) => {
    for (const step of steps) {
      const key = `${step.edgeId}|${step.forward ? 'f' : 'b'}`
      out.push(makeSegment(step, frozen.has(key) ? 'frozen' : kind, 0))
    }
  }
  if (trialActive.value && trial.value) {
    // 正式路线里也会出现的段保持实线, 只有试算才新增的段用橙色虚线
    const baselineKeys = new Set<string>()
    for (const leg of [...frozenLegs.value, ...trial.value.baseline.legs]) {
      for (const s of leg.stepsList) baselineKeys.add(`${s.edgeId}|${s.forward ? 'f' : 'b'}`)
    }
    // 先画正式路线 (试算后不再经过的段用灰色虚线), 再叠加试算新增段
    const trialKeys = new Set<string>()
    for (const leg of trial.value.plan.legs) {
      for (const s of leg.stepsList) trialKeys.add(`${s.edgeId}|${s.forward ? 'f' : 'b'}`)
    }
    for (const step of [...frozenLegs.value, ...trial.value.baseline.legs].flatMap((l) => l.stepsList)) {
      const key = `${step.edgeId}|${step.forward ? 'f' : 'b'}`
      const kind: MapSegment['kind'] = frozen.has(key) ? 'frozen' : trialKeys.has(key) ? 'route' : 'ghost'
      out.push(makeSegment(step, kind, 0))
    }
    for (const step of trial.value.plan.legs.flatMap((l) => l.stepsList)) {
      const key = `${step.edgeId}|${step.forward ? 'f' : 'b'}`
      if (baselineKeys.has(key)) continue
      out.push(makeSegment(step, 'trial', 0))
    }
  } else {
    addSteps(displaySteps.value, 'route')
  }
  return out
})

function arrowPoints(seg: MapSegment): string {
  const t = 0.58
  const mx = seg.x1 + (seg.x2 - seg.x1) * t
  const my = seg.y1 + (seg.y2 - seg.y1) * t
  const dx = seg.x2 - seg.x1
  const dy = seg.y2 - seg.y1
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const size = 1.9
  const tip = { x: mx + ux * size, y: my + uy * size }
  const left = { x: mx - ux * size * 0.3 - uy * size * 0.7, y: my - uy * size * 0.3 + ux * size * 0.7 }
  const right = { x: mx - ux * size * 0.3 + uy * size * 0.7, y: my - uy * size * 0.3 - ux * size * 0.7 }
  return `${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`
}

const closureMarks = computed(() => {
  const marks: { key: string; x: number; y: number; text: string; title: string }[] = []
  for (const c of CLOSURES) {
    if (!effectiveConditions.value.closures[c.id]) continue
    const edge = graph.edges.find((e) => e.id === c.edgeId)
    if (!edge) continue
    const pos = midPoint(edge.from, edge.to, 0.55, 2.9)
    marks.push({
      key: c.id,
      x: pos.x,
      y: pos.y,
      text: '封',
      title: `${c.label}: ${c.note}`,
    })
  }
  return marks
})

const blockerMarks = computed(() => {
  const stop = displayPlan.value.firstUnreachableStop
  if (!stop) return []
  const out: { key: string; x: number; y: number; title: string }[] = []
  for (const b of stop.blockers) {
    if (!b.edgeId) continue
    const edge = graph.edges.find((e) => e.id === b.edgeId)
    if (!edge) continue
    const a = coord(edge.from)
    const c = coord(edge.to)
    out.push({
      key: `${b.edgeId}|${b.message}`,
      x: (a.x + c.x) / 2,
      y: (a.y + c.y) / 2,
      title: b.message,
    })
  }
  return out
})

const stopNumbers = computed(() => {
  const map = new Map<string, number>()
  stops.value.forEach((id, i) => map.set(id, i + 1))
  return map
})

function nodeClass(id: string): string {
  const classes: string[] = ['node-dot']
  const node = nodePos.get(id)
  if (node?.landmark) classes.push('landmark')
  if (node?.steps) classes.push('steps')
  if (id === startId.value) classes.push('start')
  if (stopNumbers.value.has(id)) classes.push('stop')
  return classes.join(' ')
}

function labelX(id: string): number {
  const n = coord(id)
  return n.x > 82 ? n.x - 3.2 : n.x + 3.2
}

function labelAnchor(id: string): string {
  return coord(id).x > 82 ? 'end' : 'start'
}

function onNodeActivate(id: string) {
  toggleStop(id)
}

const hasRoute = computed(() => segments.value.length > 0)
const failed = computed(() => !displayPlan.value.found)
const frozenCount = computed(() => frozenPrefix.value?.completedStops ?? 0)
</script>

<template>
  <div>
    <div class="map-wrap">
      <svg
        class="map-svg"
        viewBox="-7 -7 114 114"
        role="group"
        aria-label="虚拟街巷路线图"
      >
        <g aria-hidden="true">
          <line
            v-for="edge in graph.edges"
            :key="`base-${edge.id}`"
            class="edge-base"
            :class="{ 'edge-steps': edge.steps }"
            :x1="coord(edge.from).x"
            :y1="coord(edge.from).y"
            :x2="coord(edge.to).x"
            :y2="coord(edge.to).y"
          >
            <title>
              {{ edge.street }}: {{ nodeName.get(edge.from) }} ↔ {{ nodeName.get(edge.to) }} ·
              {{ edge.lengthM }}m{{ edge.steps ? ' · 台阶' : '' }}{{ edge.oneway ? ' · 单行' : '' }}
            </title>
          </line>
        </g>

        <g aria-hidden="true">
          <g v-for="mark in closureMarks" :key="mark.key">
            <circle :cx="mark.x" :cy="mark.y" r="2.6" fill="#c25c45" />
            <text
              :x="mark.x"
              :y="mark.y + 0.8"
              text-anchor="middle"
              font-size="2.1"
              fill="#fff"
              font-weight="700"
            >
              {{ mark.text }}
            </text>
            <title>{{ mark.title }}</title>
          </g>
          <g v-for="mark in blockerMarks" :key="mark.key">
            <circle :cx="mark.x" :cy="mark.y" r="2.9" fill="none" stroke="#a8321f" stroke-width="0.9" stroke-dasharray="1 0.7" />
            <title>{{ mark.title }}</title>
          </g>
        </g>

        <g v-if="segments.length">
          <g v-for="seg in segments" :key="seg.key">
            <line
              class="route-line"
              :class="seg.kind"
              :x1="seg.x1"
              :y1="seg.y1"
              :x2="seg.x2"
              :y2="seg.y2"
            />
            <polygon class="route-arrow" :class="seg.kind" :points="arrowPoints(seg)" />
            <title>{{ seg.label }}</title>
          </g>
        </g>

        <g>
          <g
            v-for="node in graph.nodes"
            :key="node.id"
            role="button"
            tabindex="0"
            :aria-label="`${node.name}${node.steps ? '，有台阶' : ''}，${stopNumbers.has(node.id) ? `第 ${stopNumbers.get(node.id)} 个必到站` : '未选为必到站'}${node.id === startId ? '，起点' : ''}`"
            :aria-pressed="stopNumbers.has(node.id)"
            class="node-group"
            @click="onNodeActivate(node.id)"
            @keydown.enter.prevent="onNodeActivate(node.id)"
            @keydown.space.prevent="onNodeActivate(node.id)"
          >
            <circle :cx="node.x" :cy="node.y" r="5.2" class="node-hit" />
            <circle :cx="node.x" :cy="node.y" r="2.7" :class="nodeClass(node.id)" />
            <text
              v-if="node.steps"
              :x="node.x"
              :y="node.y + 0.95"
              text-anchor="middle"
              font-size="2"
              fill="#705220"
            >
              台
            </text>
            <template v-if="stopNumbers.has(node.id)">
              <circle
                :cx="node.x + 2.9"
                :cy="node.y - 3.1"
                r="2.4"
                class="node-badge"
                :class="{ start: node.id === startId }"
              />
              <text
                :x="node.x + 2.9"
                :y="node.y - 2.25"
                text-anchor="middle"
                font-size="2.5"
                fill="#fff"
                font-weight="700"
              >
                {{ stopNumbers.get(node.id) }}
              </text>
            </template>
            <text
              :x="labelX(node.id)"
              :y="node.y + 1"
              :text-anchor="labelAnchor(node.id)"
              class="node-label"
              :class="{ emphasis: node.id === startId || stopNumbers.has(node.id) }"
            >
              {{ node.name }}
            </text>
          </g>
        </g>
      </svg>

      <div class="map-overlay-note">
        <span v-if="trialActive" class="pill trial">试算路线 · 未写入条件</span>
        <span v-if="frozenCount" class="pill accent">已冻结 {{ frozenCount }} 段</span>
        <span v-if="failed && !trialActive" class="pill danger">路线不通</span>
        <span v-if="!hasRoute" class="pill">先选必到站</span>
      </div>
    </div>

    <div class="legend">
      <span class="legend-item">
        <span class="legend-swatch" style="border-color: var(--route)"></span>实际路线
      </span>
      <span v-if="trialActive" class="legend-item">
        <span class="legend-swatch dashed" style="border-color: var(--trial)"></span>试算新增段
      </span>
      <span v-if="trialActive" class="legend-item">
        <span class="legend-swatch dashed" style="border-color: #8a8275"></span>试算后不再经过
      </span>
      <span v-if="frozenCount && !compareActive" class="legend-item">
        <span class="legend-swatch" style="border-color: #7d766a"></span>已走过 (冻结)
      </span>
      <template v-if="compareActive">
        <span class="legend-item">
          <span class="legend-swatch" style="border-color: var(--compare-common)"></span>A/B 共用
        </span>
        <span class="legend-item">
          <span class="legend-swatch" style="border-color: #2f6fb0"></span>仅 A
        </span>
        <span class="legend-item">
          <span class="legend-swatch" style="border-color: #a0449a"></span>仅 B
        </span>
      </template>
      <span class="legend-item">
        <span class="legend-swatch dashed" style="border-color: #c25c45"></span>台阶 / 封路标记
      </span>
      <span class="legend-item">点击节点可加入或移除必到站</span>
    </div>
    <p class="hint" style="margin-top: 8px">
      箭头表示实际通行方向。封路标记上的「封」会随当前条件组变化；红圈标出挡住去路的受控路段。
    </p>
  </div>
</template>
