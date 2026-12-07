<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { state, actions } from './state/store'
import { PRESETS } from './domain/presets'
import { VIEW_ORDER } from './domain/views'
import VoxelPreview from './components/VoxelPreview.vue'
import PlatformEditor from './components/PlatformEditor.vue'
import ViewCard from './components/ViewCard.vue'
import SolvePanel from './components/SolvePanel.vue'
import PresetGuide from './components/PresetGuide.vue'
import SavePanel from './components/SavePanel.vue'

function onKeydown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null
  const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  if (typing) return
  const mod = e.metaKey || e.ctrlKey
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    if (e.shiftKey) actions.redo()
    else actions.undo()
  } else if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault()
    actions.redo()
  }
  if (e.key === 'Escape' && state.probe) actions.setProbe(null)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function savedLabel(): string {
  if (!state.lastSavedAt) return '自动保存已开启'
  return `已自动保存 ${new Date(state.lastSavedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
}
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="34" height="34">
            <rect x="3" y="18" width="8" height="9" rx="1.5" fill="#6366f1" />
            <rect x="12" y="12" width="8" height="15" rx="1.5" fill="#4f46e5" />
            <rect x="21" y="18" width="8" height="9" rx="1.5" fill="#818cf8" />
            <rect x="12" y="5" width="8" height="7" rx="1.5" fill="#a5b4fc" />
          </svg>
        </span>
        <div class="brand-text">
          <h1>积木投影实验室</h1>
          <p>4×4 积木台 · 正 / 侧 / 顶三视图 · 矛盾定位与可行性求解</p>
        </div>
      </div>

      <nav class="mode-switch" role="tablist" aria-label="工作入口">
        <button
          type="button"
          role="tab"
          :aria-selected="state.mode === 'build'"
          class="mode-btn"
          :class="{ active: state.mode === 'build' }"
          @click="actions.setMode('build')"
        >
          <span class="mode-ico">🧱</span>
          <span class="mode-label">摆积木<small>实时派生三视图</small></span>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="state.mode === 'target'"
          class="mode-btn"
          :class="{ active: state.mode === 'target' }"
          @click="actions.setMode('target')"
        >
          <span class="mode-ico">🎯</span>
          <span class="mode-label">填目标投影<small>独立编辑三张影子</small></span>
        </button>
      </nav>

      <div class="autosave" :title="savedLabel()">
        <span class="save-dot"></span>{{ savedLabel() }}
      </div>
    </header>

    <section class="preset-bar card" aria-label="内置课堂案例">
      <span class="pb-label">内置演示案例</span>
      <div class="pb-buttons">
        <button
          v-for="p in PRESETS"
          :key="p.id"
          type="button"
          class="preset-btn"
          :class="[`preset-${p.tag}`, { active: state.activePresetId === p.id }]"
          @click="actions.loadPreset(p.id)"
        >
          <span class="preset-dot"></span>{{ p.name }}
        </button>
      </div>
      <button type="button" class="btn btn-ghost btn-sm pb-clear" @click="actions.clearTargets()">清空目标图</button>
    </section>

    <main class="workspace">
      <div class="col col-left">
        <VoxelPreview />
        <PlatformEditor />
        <SavePanel />
      </div>

      <div class="col col-right">
        <section class="views-legend-bar">
          <div class="legend-items">
            <span><i class="sw sw-match"></i>吻合（目标＝实际）</span>
            <span><i class="sw sw-extra"></i>多出（实际有 / 目标无）</span>
            <span><i class="sw sw-missing"></i>少了（目标有 / 实际无）</span>
            <span><i class="sw sw-probe"></i>点格定位线</span>
            <span><i class="sw sw-conflict"></i>冲突证据格</span>
          </div>
          <p class="legend-tip">每张图四周都标注了观察位置与图格朝向；点格可在 3D 中定位，旋转到背面指向不变。</p>
        </section>

        <section class="views-grid">
          <ViewCard v-for="v in VIEW_ORDER" :key="v" :view="v" />
        </section>

        <PresetGuide />
        <SolvePanel />
      </div>
    </main>

    <footer class="app-footer">
      <p>
        课堂练习提示：先在「摆积木」里挪几格，观察三视图的橙/蓝差异；再用「检查可行性」让求解器判断整组目标是否有解，
        无解时按证据格逐一定位矛盾。所有数据仅保存在本机浏览器。
      </p>
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  max-width: 1560px;
  margin: 0 auto;
  padding: 16px 18px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.topbar {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}
.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.brand-mark {
  width: 46px;
  height: 46px;
  border-radius: 13px;
  background: #fff;
  border: 1px solid #e2e8f0;
  display: grid;
  place-items: center;
  box-shadow: 0 6px 16px rgba(15, 23, 42, 0.08);
  flex: none;
}
.brand-text h1 {
  margin: 0;
  font-size: 21px;
  font-weight: 900;
  letter-spacing: 0.5px;
  color: #0f172a;
}
.brand-text p {
  margin: 2px 0 0;
  font-size: 12px;
  color: #64748b;
}
.mode-switch {
  display: flex;
  background: #e2e8f0;
  border-radius: 14px;
  padding: 4px;
  gap: 4px;
  margin-left: auto;
}
.mode-btn {
  display: flex;
  align-items: center;
  gap: 9px;
  border: none;
  background: transparent;
  border-radius: 11px;
  padding: 8px 16px;
  cursor: pointer;
  color: #475569;
  font-weight: 800;
  font-size: 14px;
  transition: all 0.16s ease;
}
.mode-btn small {
  display: block;
  font-size: 10.5px;
  font-weight: 600;
  color: #94a3b8;
  text-align: left;
}
.mode-btn.active {
  background: #fff;
  color: #4338ca;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.12);
}
.mode-btn.active small {
  color: #818cf8;
}
.mode-ico {
  font-size: 19px;
}
.autosave {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: #64748b;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 999px;
  padding: 7px 13px;
  white-space: nowrap;
}
.save-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #22c55e;
  box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.18);
}
.preset-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  flex-wrap: wrap;
}
.pb-label {
  font-size: 13px;
  font-weight: 800;
  color: #334155;
  white-space: nowrap;
}
.pb-buttons {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  flex: 1;
}
.preset-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1.5px solid #e2e8f0;
  background: #fff;
  border-radius: 999px;
  padding: 7px 14px;
  font-size: 13px;
  font-weight: 700;
  color: #475569;
  cursor: pointer;
  transition: all 0.14s ease;
}
.preset-btn:hover {
  transform: translateY(-1px);
  box-shadow: 0 5px 12px rgba(15, 23, 42, 0.1);
}
.preset-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.preset-unsat .preset-dot { background: #dc2626; }
.preset-unique .preset-dot { background: #16a34a; }
.preset-multiple .preset-dot { background: #d97706; }
.preset-btn.preset-unsat.active { border-color: #dc2626; color: #b91c1c; background: #fef2f2; }
.preset-btn.preset-unique.active { border-color: #16a34a; color: #15803d; background: #f0fdf4; }
.preset-btn.preset-multiple.active { border-color: #d97706; color: #b45309; background: #fffbeb; }
.pb-clear {
  margin-left: auto;
}
.workspace {
  display: grid;
  grid-template-columns: minmax(400px, 500px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.views-legend-bar {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 16px;
  padding: 11px 16px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}
.legend-items {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  font-size: 12.5px;
  font-weight: 600;
  color: #475569;
}
.legend-items span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sw {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  display: inline-block;
  border: 1.5px solid rgba(15, 23, 42, 0.12);
}
.sw-match { background: #22c55e; }
.sw-extra { background: #f59e0b; }
.sw-missing { background: repeating-linear-gradient(45deg, #dbeafe 0 4px, #bfdbfe 4px 8px); border-color: #3b82f6; }
.sw-probe { background: #fff; border: 3px solid #0f172a; }
.sw-conflict { background: #fff; border: 3px solid #dc2626; border-radius: 50%; }
.legend-tip {
  margin: 7px 0 0;
  font-size: 12px;
  color: #94a3b8;
  line-height: 1.6;
}
.views-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}
.app-footer {
  margin-top: 4px;
  text-align: center;
}
.app-footer p {
  margin: 0 auto;
  max-width: 980px;
  font-size: 12px;
  line-height: 1.8;
  color: #94a3b8;
}

@media (max-width: 1280px) {
  .views-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 1080px) {
  .workspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .mode-switch {
    margin-left: 0;
    width: 100%;
  }
  .mode-btn {
    flex: 1;
    justify-content: center;
  }
  .autosave {
    margin-left: auto;
  }
}
@media (max-width: 640px) {
  .app-shell { padding: 12px 10px 24px; }
  .views-grid { grid-template-columns: minmax(0, 1fr); }
  .brand-text h1 { font-size: 18px; }
  .pb-clear { margin-left: 0; }
}
</style>
