import './styles.css';
import { ProfileEditor } from './ui/ProfileEditor';
import { LatheView } from './ui/LatheView';
import { StudioStore } from './state/studio';
import { PRESETS } from './core/presets';

const store = new StudioStore();
// 暴露给端到端测试与控制台调试使用。
(window as unknown as { __store: StudioStore }).__store = store;

const canvas2d = document.getElementById('profile-canvas') as HTMLCanvasElement;
const view3dContainer = document.getElementById('view3d') as HTMLDivElement;

const editor = new ProfileEditor(canvas2d, {
  onProfileChange: (points) => store.setPoints(points),
  onSelectionChange: (index) => store.setSelected(index),
});
// 暴露给端到端测试与控制台调试使用。
(window as unknown as { __editor: ProfileEditor }).__editor = editor;

const view = new LatheView(view3dContainer, {
  onSelectPoint: (index) => store.setSelected(index),
});

// ---- 工具栏控件 ----
const presetSelect = document.getElementById('preset') as HTMLSelectElement;
for (const preset of PRESETS) {
  const opt = document.createElement('option');
  opt.value = preset.id;
  opt.textContent = preset.label;
  presetSelect.appendChild(opt);
}
presetSelect.value = PRESETS[0].id;
presetSelect.addEventListener('change', () => {
  store.loadPreset(presetSelect.value);
});

const segInput = document.getElementById('segments') as HTMLInputElement;
const segValue = document.getElementById('segments-value') as HTMLSpanElement;
segInput.addEventListener('input', () => {
  const v = Number(segInput.value);
  segValue.textContent = String(v);
  store.setRadialSegments(v);
});

const sweepInput = document.getElementById('sweep') as HTMLInputElement;
const sweepValue = document.getElementById('sweep-value') as HTMLSpanElement;
const fullBtn = document.getElementById('sweep-full') as HTMLButtonElement;
const halfBtn = document.getElementById('sweep-half') as HTMLButtonElement;
sweepInput.addEventListener('input', () => {
  const v = Number(sweepInput.value);
  sweepValue.textContent = `${v}°`;
  store.setSweep(v);
});
fullBtn.addEventListener('click', () => {
  sweepInput.value = '360';
  sweepValue.textContent = '360°';
  store.setSweep(360);
});
halfBtn.addEventListener('click', () => {
  sweepInput.value = '180';
  sweepValue.textContent = '180°';
  store.setSweep(180);
});

const wireToggle = document.getElementById('wireframe') as HTMLInputElement;
wireToggle.addEventListener('change', () => view.setWireframe(wireToggle.checked));

const doubleToggle = document.getElementById('double-sided') as HTMLInputElement;
doubleToggle.addEventListener('change', () => view.setDoubleSided(doubleToggle.checked));

const rotateToggle = document.getElementById('auto-rotate') as HTMLInputElement;
rotateToggle.addEventListener('change', () => view.setAutoRotate(rotateToggle.checked));

const sharpBtn = document.getElementById('toggle-sharp') as HTMLButtonElement;
const deleteBtn = document.getElementById('delete-point') as HTMLButtonElement;
sharpBtn.addEventListener('click', () => editor.toggleSharp());
deleteBtn.addEventListener('click', () => {
  const sel = editor.getSelected();
  if (sel !== null) editor.deletePoint(sel);
});

const exportBtn = document.getElementById('export-obj') as HTMLButtonElement;
const vertexCountEl = document.getElementById('vertex-count') as HTMLSpanElement;
const faceCountEl = document.getElementById('face-count') as HTMLSpanElement;
const statusEl = document.getElementById('status') as HTMLDivElement;
const issuesEl = document.getElementById('issues') as HTMLUListElement;

exportBtn.addEventListener('click', () => {
  const result = store.exportOBJ();
  if (!result) return;
  const blob = new Blob([result.text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'lathe-cup.obj';
  a.click();
  URL.revokeObjectURL(url);
});

// ---- 状态同步到两个视图 ----
let lastPointSignature = '';
let lastMeshVersion = -1;
store.subscribe((state) => {
  // 二维编辑器：仅在剖面数据真的变化时回灌，避免拖拽中被重置视图。
  const signature = JSON.stringify(state.points);
  if (signature !== lastPointSignature) {
    lastPointSignature = signature;
    editor.setProfile(state.points);
  }
  editor.setValidation(state.validation);
  editor.setSelected(state.selected);
  // 坏剖面时标记对应的是上一次有效剖面，索引可能错位，不高亮以免误导。
  view.setSelected(state.validation.valid ? state.selected : null);

  // 三维网格只在 meshVersion 变化时重建；坏剖面编辑不改变版本，
  // 因此冻结网格与标记都不会被无效形状污染。
  if (state.mesh && state.meshVersion !== lastMeshVersion) {
    lastMeshVersion = state.meshVersion;
    // 标记对齐"构建出当前网格的那份剖面"：坏剖面时取上一次有效点，
    // 标记不会漂到冻结网格之外。
    const markerProfile = state.validation.valid
      ? state.points
      : store.getLastValidPoints();
    view.updateMesh(state.mesh, markerProfile);
    view.setWireframe(wireToggle.checked);
    view.setDoubleSided(doubleToggle.checked);
  }
  if (state.mesh) {
    vertexCountEl.textContent = String(state.mesh.vertexCount);
    faceCountEl.textContent = String(state.mesh.faceCount);
  }

  // 校验状态与问题清单。
  if (state.validation.valid) {
    statusEl.textContent = '✓ 剖面有效，网格已更新';
    statusEl.className = 'status ok';
    issuesEl.innerHTML = '';
    exportBtn.disabled = false;
  } else {
    statusEl.textContent = `✗ 剖面有 ${state.validation.issues.length} 个问题 — 三维仍显示上一次有效形状`;
    statusEl.className = 'status bad';
    issuesEl.innerHTML = '';
    for (const issue of state.validation.issues) {
      const li = document.createElement('li');
      li.textContent = issue.message;
      issuesEl.appendChild(li);
    }
    exportBtn.disabled = true;
  }

  // 选中点相关按钮状态。
  const hasSelection = state.selected !== null;
  sharpBtn.disabled = !hasSelection;
  deleteBtn.disabled = !hasSelection || state.points.length <= 3;
  if (hasSelection) {
    sharpBtn.textContent = editor.isSelectedSharp() ? '取消硬折角' : '设为硬折角';
  } else {
    sharpBtn.textContent = '设为硬折角';
  }
});

window.addEventListener('resize', () => editor.resize());
