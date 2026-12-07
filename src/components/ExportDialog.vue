<script setup lang="ts">
import { ref } from 'vue'
import { board } from '../core/store'
import { SCENE_PRESETS } from '../core/scenes'
import {
  buildSheetHTML,
  downloadText,
  previewHTML,
  type SheetFigure,
} from '../core/exportSheet'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const keepRefs = ref(true)
const busy = ref<string | null>(null)

function currentFigure(): SheetFigure {
  return {
    title: `${board.sceneName} · 练习图`,
    subtitle: '当前画板状态导出（含本次调整）',
    brief: board.sceneBrief,
    doc: board.doc,
  }
}

function packFigures(): SheetFigure[] {
  const ids = ['outside-vp', 'shared-corner']
  return SCENE_PRESETS.filter((s) => ids.includes(s.id)).map((s) => ({
    title: s.name.replace(/^样稿 · /, ''),
    subtitle: s.subtitle,
    brief: s.brief,
    doc: s,
  }))
}

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

function doDownload(kind: 'current' | 'pack'): void {
  busy.value = kind
  try {
    const html =
      kind === 'current'
        ? buildSheetHTML([currentFigure()], {
            keepRefs: keepRefs.value,
            docTitle: `${board.sceneName} · 两点透视练习图`,
          })
        : buildSheetHTML(packFigures(), {
            keepRefs: keepRefs.value,
            docTitle: '两点透视练习样稿包（图外消失点 / 共享角点）',
          })
    const name =
      kind === 'current'
        ? `透视练习图-${board.sceneId}-${stamp()}.html`
        : `透视练习样稿包-图外VP与共享角点-${stamp()}.html`
    downloadText(name, html)
  } finally {
    setTimeout(() => (busy.value = null), 400)
  }
}

function doPreview(kind: 'current' | 'pack'): void {
  const html =
    kind === 'current'
      ? buildSheetHTML([currentFigure()], {
          keepRefs: keepRefs.value,
          docTitle: `${board.sceneName} · 两点透视练习图`,
        })
      : buildSheetHTML(packFigures(), {
          keepRefs: keepRefs.value,
          docTitle: '两点透视练习样稿包（图外消失点 / 共享角点）',
        })
  previewHTML(html)
}

void props
</script>

<template>
  <div v-if="open" class="modal-mask" @click.self="emit('close')">
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="导出练习图">
      <header class="modal-head">
        <h2>输出单独打开的练习图</h2>
        <button class="modal-close" @click="emit('close')" aria-label="关闭">×</button>
      </header>

      <div class="modal-body">
        <label class="export-option">
          <input type="checkbox" v-model="keepRefs" />
          <span>
            <strong>保留参照线</strong>
            <small>水平线、两组消失点（含画外边缘箭头）、各边延长线与错点标记；取消后输出纯草图练习图</small>
          </span>
        </label>

        <div class="export-block">
          <div class="export-block-head">
            <div>
              <h3>① 当前画板</h3>
              <p>导出正在编辑的《{{ board.sceneName }}》当前状态为一个独立 HTML 文件，双击即可离线打开、打印或发学生。</p>
            </div>
          </div>
          <div class="export-actions">
            <button class="btn-primary" @click="doDownload('current')">下载 HTML</button>
            <button class="btn-ghost" @click="doPreview('current')">新标签预览</button>
          </div>
        </div>

        <div class="export-block">
          <div class="export-block-head">
            <div>
              <h3>② 规定样稿包（两例）</h3>
              <p>
                一个自包含 HTML 内含两张练习图：
                <b>消失点在图外</b>（VP-A x=-560、VP-B x=1580，带边缘参照）与
                <b>共享角点改坏邻边</b>（拖动 sC 后 A/B 邻边同时失准，含冲突线）。
              </p>
            </div>
          </div>
          <div class="export-actions">
            <button class="btn-primary" @click="doDownload('pack')">下载练习包 HTML</button>
            <button class="btn-ghost" @click="doPreview('pack')">新标签预览</button>
          </div>
        </div>

        <p class="export-note">
          导出文件只含内联 SVG 与样式，不依赖网络或本工程；参照线开关对本次导出的所有图生效。
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  padding: 20px;
}
.modal-card {
  width: min(640px, 100%);
  max-height: 88vh;
  overflow-y: auto;
  background: #fff;
  border-radius: 16px;
  box-shadow: 0 24px 70px rgba(15, 23, 42, 0.35);
}
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 22px 12px;
  border-bottom: 1px solid #eef2f7;
  position: sticky;
  top: 0;
  background: #fff;
  border-radius: 16px 16px 0 0;
}
.modal-head h2 { margin: 0; font-size: 17px; color: #0f172a; }
.modal-close {
  border: none;
  background: #f1f5f9;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  font-size: 19px;
  color: #475569;
  cursor: pointer;
  line-height: 1;
}
.modal-close:hover { background: #e2e8f0; }
.modal-body { padding: 16px 22px 22px; }
.export-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 12px 14px;
  cursor: pointer;
  margin-bottom: 16px;
}
.export-option input { width: 17px; height: 17px; margin-top: 2px; accent-color: #2563eb; }
.export-option strong { display: block; font-size: 14px; color: #0f172a; }
.export-option small { display: block; font-size: 12px; color: #64748b; line-height: 1.55; margin-top: 2px; }
.export-block {
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px;
  margin-bottom: 14px;
}
.export-block-head h3 { margin: 0 0 6px; font-size: 14.5px; color: #0f172a; }
.export-block-head p { margin: 0 0 12px; font-size: 12.5px; color: #64748b; line-height: 1.65; }
.export-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.btn-primary {
  border: none;
  border-radius: 9px;
  padding: 9px 18px;
  font-size: 13.5px;
  font-weight: 700;
  color: #fff;
  background: linear-gradient(180deg, #2563eb, #1d4ed8);
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.28);
}
.btn-primary:hover { filter: brightness(1.06); }
.btn-ghost {
  border: 1px solid #cbd5e1;
  background: #fff;
  border-radius: 9px;
  padding: 9px 18px;
  font-size: 13.5px;
  font-weight: 600;
  color: #334155;
  cursor: pointer;
}
.btn-ghost:hover { border-color: #2563eb; color: #2563eb; }
.export-note { margin: 4px 2px 0; font-size: 11.5px; color: #94a3b8; line-height: 1.6; }
</style>
