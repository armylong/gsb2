<script setup lang="ts">
import { computed } from 'vue'
import { compositeOver, contrastRatio, toCss, type RGBA } from '../theme/color'
import type { Mode, ResMap } from '../theme/resolve'
import { columns, resFor, tokenDisplay } from '../store'
import { fragments, walkFragment } from '../fragments'

interface Row {
  key: string
  where: string
  state: string
  role: 'text' | 'border'
  token: string
  textCss: string
  bgCss: string
  layers: string[]
  ratio: number
  stale: boolean
}

interface Group {
  key: string
  title: string
  rows: Row[]
}

/** 沿背景栈自外向内合成，得到该元素实际背后的颜色 */
function effectiveBg(res: ResMap, mode: Mode, stack: string[]): { rgba: RGBA; stale: boolean; layers: string[] } {
  let eff: RGBA = mode === 'light' ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 }
  let stale = false
  const layers: string[] = []
  for (const token of stack) {
    const d = tokenDisplay(res, mode, token)
    if (d.rgba) eff = compositeOver(d.rgba, eff)
    if (d.stale) stale = true
    layers.push(`${token}: ${d.css}${d.stale ? '（过期）' : ''}`)
  }
  return { rgba: eff, stale, layers }
}

const groups = computed<Group[]>(() => {
  const seen = new Set<string>()
  const out: Group[] = []
  for (const col of columns) {
    const key = `${col.source}|${col.mode}`
    if (seen.has(key)) continue
    seen.add(key)
    const { res, name } = resFor(col.source)
    const modeLabel = col.mode === 'light' ? '普通' : '暗色'
    const rows: Row[] = []
    for (const f of fragments) {
      for (const e of walkFragment(f)) {
        if (e.role === 'bg') continue
        const bg = effectiveBg(res, col.mode, e.bgStack)
        const fg = tokenDisplay(res, col.mode, e.token)
        // 文字本身也可能半透明，先叠到背景上再算对比度
        const fgEff = fg.rgba ? compositeOver(fg.rgba, bg.rgba) : null
        const ratio = fgEff ? contrastRatio(fgEff, bg.rgba) : 0
        rows.push({
          key: `${key}|${f.id}|${e.label}|${e.state}|${e.role}`,
          where: `${f.title} / ${e.label}`,
          state: e.state,
          role: e.role,
          token: e.token,
          textCss: fg.css,
          bgCss: toCss(bg.rgba),
          layers: bg.layers,
          ratio,
          stale: bg.stale || fg.stale,
        })
      }
    }
    out.push({ key, title: `${name} · ${modeLabel}`, rows })
  }
  return out
})

function badge(row: Row): { text: string; cls: string } {
  const threshold = row.role === 'text' ? 4.5 : 3
  if (row.ratio >= threshold) return { text: '达标', cls: 'ok' }
  if (row.role === 'text' && row.ratio >= 3) return { text: '仅大字可用', cls: 'warn' }
  return { text: '不足', cls: 'bad' }
}
</script>

<template>
  <div class="inspector">
    <h3>对比度检查</h3>
    <p class="hint">文字 ≥ 4.5 达标；边框 ≥ 3 达标。半透明颜色按各自实际背景分别合成后再计算。</p>
    <div v-for="g in groups" :key="g.key" class="group">
      <h4>{{ g.title }}</h4>
      <div v-for="r in g.rows" :key="r.key" class="row" :class="{ stale: r.stale }">
        <div class="row-head">
          <span class="where">{{ r.where }} · {{ r.state }} · {{ r.role === 'text' ? '文字' : '边框' }}</span>
          <span class="badge" :class="badge(r).cls">{{ badge(r).text }} {{ r.ratio.toFixed(2) }}</span>
        </div>
        <div class="row-body">
          <span class="pair">
            <span class="sw" :style="{ background: r.textCss }" />{{ r.token }}
          </span>
          <span class="pair" :title="'背景合成：\n' + r.layers.join('\n')">
            <span class="sw" :style="{ background: r.bgCss }" />实际背景
            <em v-if="r.layers.length > 1">（{{ r.layers.length }} 层合成）</em>
          </span>
          <span v-if="r.stale" class="stale-tag">过期</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.inspector h3 {
  font-size: 13px;
  margin: 0 0 4px;
  color: #555;
}
.hint {
  font-size: 11px;
  color: #999;
  margin: 0 0 10px;
}
.group h4 {
  font-size: 12px;
  margin: 12px 0 6px;
  color: #333;
}
.row {
  border: 1px solid #e4e6ea;
  border-radius: 6px;
  padding: 6px 8px;
  margin-bottom: 6px;
  background: #fff;
}
.row.stale {
  border-style: dashed;
  border-color: #d98080;
}
.row-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.where {
  color: #555;
}
.badge {
  flex: none;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 99px;
}
.badge.ok {
  background: #e3f4e8;
  color: #1d7a3d;
}
.badge.warn {
  background: #fdf3d8;
  color: #9a6b00;
}
.badge.bad {
  background: #fde3e3;
  color: #b02020;
}
.row-body {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 5px;
  font-size: 11px;
  color: #777;
  flex-wrap: wrap;
}
.pair {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: ui-monospace, monospace;
}
.pair em {
  font-style: normal;
  color: #aaa;
}
.sw {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  border: 1px solid rgba(0, 0, 0, 0.15);
}
.stale-tag {
  color: #c02525;
  font-size: 11px;
}
</style>
