<script setup lang="ts">
import { computed, ref } from 'vue'
import { clipTrack } from '../core/tracks'
import { fmt3 } from '../core/format'
import { exportFrameListText, downloadText, state } from '../core/state'
import type { Clip } from '../core/types'

const props = defineProps<{ clip: Clip }>()
const emit = defineEmits<{ close: [] }>()

const copied = ref(false)
async function copyList(): Promise<void> {
  try {
    await navigator.clipboard.writeText(exportFrameListText(props.clip))
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    copied.value = false
  }
}
function downloadList(): void {
  downloadText(`${props.clip.id}.framewatch.txt`, exportFrameListText(props.clip), 'text/plain')
}

const rows = computed(() => {
  void state.tick
  const track = clipTrack(props.clip, `C${props.clip.colorIndex + 1}`)
  return track.frames.map((f) => ({
    frameNo: f.frameNo,
    t: fmt3(f.t),
    offset: fmt3(f.offset),
    fromMark: (f.t - props.clip.markAt >= 0 ? '+' : '') + fmt3(f.t - props.clip.markAt),
    gap: f.gapBefore > 0 ? `${f.gapBefore} 帧间隔` : '',
  }))
})
</script>

<template>
  <div class="backdrop" @click.self="emit('close')">
    <div class="dialog" role="dialog" aria-modal="true">
      <div class="dlg-head">
        <h3>帧清单 · {{ 'C' + (clip.colorIndex + 1) }} · {{ rows.length }} 帧</h3>
        <div class="row">
          <button class="sm" @click="downloadList">导出清单</button>
          <button class="sm" @click="copyList">{{ copied ? '已复制' : '复制' }}</button>
          <button class="sm ghost" @click="emit('close')">关闭</button>
        </div>
      </div>
      <p class="tiny muted">按记录时间顺序；间隔列表示上一帧到本帧之间实际跳过的帧数。导出 JSON 可在独立回看区还原。</p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>#</th><th>帧号</th><th>原始时间</th><th>片段内</th><th>离标记</th><th>间隔</th></tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in rows" :key="r.frameNo">
              <td class="muted">{{ i + 1 }}</td>
              <td class="num">{{ r.frameNo }}</td>
              <td class="num">{{ r.t }}s</td>
              <td class="num">{{ r.offset }}s</td>
              <td class="num">{{ r.fromMark }}s</td>
              <td class="num gap-cell">{{ r.gap }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.55); display: grid; place-items: center; z-index: 40; padding: 20px; }
.dialog { width: min(720px, 100%); max-height: 82vh; background: var(--surface); border: 1px solid var(--hair-strong); border-radius: 12px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.dlg-head { display: flex; justify-content: space-between; align-items: center; }
.dlg-head h3 { margin: 0; font-size: 14px; }
.table-wrap { overflow: auto; border: 1px solid var(--hair); border-radius: 8px; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 5px 10px; border-bottom: 1px solid var(--hair); }
th { position: sticky; top: 0; background: var(--surface-2); color: var(--muted); font-weight: 500; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
tbody tr:hover { background: rgba(255,255,255,0.04); }
.gap-cell { color: #f0c46a; }
</style>
