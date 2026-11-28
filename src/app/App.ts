/**
 * Main application shell: wires state, the three.js scene, the plan-view
 * editor and the panels together.
 *
 * State rules enforced here:
 *  - The last *valid* profile is what the mesh is built from; an invalid drag
 *    shows its issue and leaves the previous model in place.
 *  - Every panel edits a plain state object and calls one `rebuild`, so the
 *    upper and lower lids can never drift out of sync with the mesh.
 *  - Exports capture both lids' configs *and* the mesh, and imports rebuild
 *    and verify the mesh before it is shown.
 */

import { SceneHost } from '../view/SceneHost';
import type { ViewMode } from '../view/SceneHost';
import { PlanView } from '../ui/PlanView';
import { SectionView } from '../ui/SectionView';
import { PRESETS, presetById } from '../core/presets';
import { analyzePolygon, validateProfile } from '../geometry/polygon';
import { computeFit, candidateEdges, edgeSectionInfo } from '../core/fit';
import { buildModel } from '../core/mesh';
import { ProfileModel } from '../core/profileModel';
import { buildRenderMesh, lambert } from '../core/smoothing';
import {
  describeFit,
  exportToJson,
  importExportJson,
  partTriangleCounts,
} from '../core/exportImport';
import { PART, PART_LABELS } from '../types';
import { checkClosed, checkVolume } from '../validate/checks';
import type { BuiltModel, ChamferFit, EndConfig, SmoothingSettings, Vec2 } from '../types';
import {
  badge,
  button,
  clear,
  downloadText,
  h,
  numberField,
  sectionHeader,
  sliderRow,
  toggle,
} from '../ui/dom';

interface AppState {
  presetId: string;
  profile: ProfileModel;
  height: number;
  upper: EndConfig;
  lower: EndConfig;
  smoothing: SmoothingSettings;
  viewMode: ViewMode;
  hardEdges: boolean;
  chamferWire: boolean;
  selectedEdge: number | null;
  sectionEnd: 'upper' | 'lower';
  /** True when the 3-D section plane should be drawn. */
  showSectionPlane: boolean;
  light: { azimuthDeg: number; elevationDeg: number; intensity: number };
  lastValidModel: BuiltModel;
}

export class App {
  private root: HTMLElement;
  private sceneHost: SceneHost;
  private planView: PlanView;
  private sectionView: SectionView;
  private state: AppState;

  private fitDebug: HTMLElement;
  private probeDebug: HTMLElement;
  private exportDebug: HTMLElement;
  private issueList: HTMLElement;
  private edgePicker: HTMLElement;
  private importMessageEl: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    const preset = presetById('rect') ?? PRESETS[0];
    const profile = new ProfileModel(preset.points);
    const poly = analyzePolygon(profile.points);
    const fit = computeFit(poly, preset.height, preset.upper, preset.lower);
    const lastValidModel = buildModel(poly, preset.height, fit);
    this.state = {
      presetId: preset.id,
      profile,
      height: preset.height,
      upper: { ...preset.upper },
      lower: { ...preset.lower },
      smoothing: {
        enabled: true,
        angleDeg: 35,
        lidChamfer: true,
        chamferWall: false,
        wallLid: false,
        averageCapCentre: false,
      },
      viewMode: 'lit',
      hardEdges: false,
      chamferWire: true,
      selectedEdge: null,
      sectionEnd: 'upper',
      showSectionPlane: true,
      light: { azimuthDeg: 35, elevationDeg: 58, intensity: 1 },
      lastValidModel,
    };

    const stageEl = h('div', { class: 'scene-stage' });
    const toolbar = this.buildToolbar();
    const scenePane = h('div', { class: 'scene-pane' }, [stageEl, toolbar]);
    this.planView = new PlanView({
      onDragStart: (i) => this.beginDrag(i),
      onDragMove: (i, p) => this.moveCorner(i, p),
      onDragEnd: () => this.endDrag(),
      onReset: () => this.resetPreset(),
      onEditHeight: (v) => this.setHeight(v),
      onEdgePick: (e) => this.selectEdge(e),
    });
    this.sectionView = new SectionView();
    this.fitDebug = h('div', { class: 'panel-body mono', 'data-test': 'fit-readout' });
    this.probeDebug = h('div', { class: 'panel-body mono', 'data-test': 'probe-readout' });
    this.exportDebug = h('div', { class: 'panel-body mono small', 'data-test': 'export-readout' });
    this.issueList = h('ul', { class: 'issue-list', 'data-test': 'issue-list' });
    this.edgePicker = h('div', { class: 'edge-picker' });
    this.importMessageEl = h('div', { class: 'import-message', 'data-test': 'import-message' });

    const sideLeft = h('aside', { class: 'side-panel side-left' });
    const sideRight = h('aside', { class: 'side-panel side-right' });
    this.buildLeftPanel(sideLeft);
    this.buildRightPanel(sideRight);
    const layout = h('div', { class: 'layout' }, [sideLeft, h('main', { class: 'centre' }, [scenePane, this.planView.element]), sideRight]);
    this.root.appendChild(layout);

    this.sceneHost = new SceneHost({ container: stageEl });
    this.sceneHost.setLight(this.state.light);
    this.sceneHost.setSmoothing(this.state.smoothing);
    this.sceneHost.setModel(this.state.lastValidModel, false);
    this.sceneHost.setViewMode(this.state.viewMode, this.state.hardEdges, this.state.chamferWire);
    this.planView.fitTo(preset.points);
    this.refreshAll();
    this.installTestHooks();
  }

  /**
   * Hooks used by `tools/smoke.ts` (browser self-check) so it can read state
   * without scraping the DOM for structured data. Harmless in normal use.
   */
  private installTestHooks(): void {
    const w = window as unknown as Record<string, unknown>;
    w.__appExportText = () =>
      exportToJson({
        model: this.state.lastValidModel,
        upper: this.state.upper,
        lower: this.state.lower,
        smoothing: this.state.smoothing,
        selectedEdge: this.state.selectedEdge ?? 0,
      });
    w.__appState = () => ({
      presetId: this.state.presetId,
      height: this.state.height,
      upper: { ...this.state.upper },
      lower: { ...this.state.lower },
      viewMode: this.state.viewMode,
      selectedEdge: this.state.selectedEdge,
      smoothing: { ...this.state.smoothing },
    });
    w.__sceneStats = () => this.sceneHost.stats();
    // A fingerprint of the mesh that changes whenever the actual vertices do,
    // not just the triangle count (width edits keep counts, change geometry).
    const fingerprintOf = (m: BuiltModel['mesh']) => {
      let sum = 0;
      for (let i = 0; i < m.positions.length; i++) sum += m.positions[i] * (i % 7 + 1);
      return { checksum: Number(sum.toFixed(3)), counts: partTriangleCounts(m) };
    };
    w.__meshFingerprint = () => fingerprintOf(this.state.lastValidModel.mesh);
    // Same, but forced through a fresh rebuild of the committed profile, so a
    // rejected drag shows up as "model did not change" even if a valid drag
    // left a newer lastValidModel behind.
    w.__lastModelFingerprint = () => {
      const poly = analyzePolygon(this.state.profile.points);
      const fit = computeFit(poly, this.state.height, this.state.upper, this.state.lower);
      return fingerprintOf(buildModel(poly, this.state.height, fit).mesh);
    };
  }

  // ------------------------------------------------------------------ toolbar

  private buildToolbar(): HTMLElement {
    const presetSel = h('select', { class: 'select', 'data-test': 'preset-select' });
    for (const p of PRESETS) {
      const opt = h('option', { value: p.id, text: p.name });
      if (p.id === this.state.presetId) opt.selected = true;
      presetSel.appendChild(opt);
    }
    presetSel.addEventListener('change', () => this.loadPreset(presetSel.value));

    const litBtn = button('普通照明', () => this.setViewMode('lit'));
    const wireBtn = button('平铺线框', () => this.setViewMode('wire'));
    litBtn.dataset.test = 'view-lit';
    wireBtn.dataset.test = 'view-wire';
    const hardToggle = toggle('涂亮原硬边', this.state.hardEdges, (v: boolean) => {
      this.state.hardEdges = v;
      this.sceneHost.setViewMode(this.state.viewMode, v, this.state.chamferWire);
    });
    hardToggle.root.dataset.test = 'hard-edge-toggle';
    const chamferWireToggle = toggle('倒角亮线', this.state.chamferWire, (v: boolean) => {
      this.state.chamferWire = v;
      this.sceneHost.setViewMode(this.state.viewMode, this.state.hardEdges, v);
    });
    chamferWireToggle.root.dataset.test = 'chamfer-wire-toggle';
    const topBtn = button('俯视', () => this.topView());
    topBtn.dataset.test = 'view-top';
    const isoBtn = button('斜视', () => this.isoView());
    isoBtn.dataset.test = 'view-iso';
    const cornerSel = h('select', { class: 'select select-small', 'data-test': 'corner-select' });
    for (let i = 0; i < this.state.lastValidModel.profile.points.length; i++) {
      cornerSel.appendChild(h('option', { value: String(i), text: `角 #${i}` }));
    }
    cornerSel.addEventListener('change', () => this.zoomCorner(Number(cornerSel.value)));
    const cornerBtn = button('沿此角放大', () => this.zoomCorner(Number(cornerSel.value)));
    cornerBtn.dataset.test = 'zoom-corner';
    const cornerPick = h('div', { class: 'toolbar-group' }, [h('span', { class: 'toolbar-hint-inline', text: '角放大' }), cornerSel, cornerBtn]);
    return h('div', { class: 'toolbar' }, [
      h('label', { class: 'inline-field' }, [h('span', { text: '样式' }), presetSel]),
      h('div', { class: 'toolbar-group' }, [litBtn, wireBtn, topBtn, isoBtn]),
      chamferWireToggle.root,
      hardToggle.root,
      cornerPick,
      h('span', { class: 'toolbar-hint', text: '右键拖动旋转 · 滚轮缩放' }),
    ]);
  }

  // -------------------------------------------------------------- side panels

  private buildLeftPanel(panel: HTMLElement): void {
    panel.appendChild(sectionHeader('轮廓与拉伸', '俯视图拖角点；无效时保留上一版模型'));
    panel.appendChild(h('div', { class: 'panel-body' }, [this.issueList]));

    // Upper lid config.
    panel.appendChild(sectionHeader('上盖倒角', '盖面内缩宽度与分段'));
    const upWidth = numberField({
      label: '倒角宽度',
      value: this.state.upper.width,
      min: 0,
      max: 500,
      step: 0.1,
      unit: 'mm',
      onChange: (v: number) => {
        this.state.upper.width = Math.max(0, v);
        this.rebuild();
      },
    });
    const upSeg = numberField({
      label: '分段数',
      value: this.state.upper.segments,
      min: 1,
      max: 64,
      step: 1,
      onChange: (v: number) => {
        this.state.upper.segments = Math.max(1, Math.round(v));
        this.rebuild();
      },
    });
    upWidth.input.dataset.test = 'upper-width';
    upSeg.input.dataset.test = 'upper-segments';
    upWidth.input.addEventListener('input', () => {
      const v = Number(upWidth.input.value);
      if (Number.isFinite(v) && v >= 0) {
        this.state.upper.width = v;
        this.rebuild();
      }
    });
    upSeg.input.addEventListener('input', () => {
      const v = Number(upSeg.input.value);
      if (Number.isFinite(v) && v >= 1) {
        this.state.upper.segments = Math.round(v);
        this.rebuild();
      }
    });
    panel.appendChild(h('div', { class: 'panel-body grid-2' }, [upWidth.root, upSeg.root]));

    // Lower lid config.
    panel.appendChild(sectionHeader('下盖倒角', '与上盖共用高度预算'));
    const lowWidth = numberField({
      label: '倒角宽度',
      value: this.state.lower.width,
      min: 0,
      max: 500,
      step: 0.1,
      unit: 'mm',
      onChange: (v: number) => {
        this.state.lower.width = Math.max(0, v);
        this.rebuild();
      },
    });
    const lowSeg = numberField({
      label: '分段数',
      value: this.state.lower.segments,
      min: 1,
      max: 64,
      step: 1,
      onChange: (v: number) => {
        this.state.lower.segments = Math.max(1, Math.round(v));
        this.rebuild();
      },
    });
    lowWidth.input.dataset.test = 'lower-width';
    lowSeg.input.dataset.test = 'lower-segments';
    lowWidth.input.addEventListener('input', () => {
      const v = Number(lowWidth.input.value);
      if (Number.isFinite(v) && v >= 0) {
        this.state.lower.width = v;
        this.rebuild();
      }
    });
    lowSeg.input.addEventListener('input', () => {
      const v = Number(lowSeg.input.value);
      if (Number.isFinite(v) && v >= 1) {
        this.state.lower.segments = Math.round(v);
        this.rebuild();
      }
    });
    panel.appendChild(h('div', { class: 'panel-body grid-2' }, [lowWidth.root, lowSeg.root]));
    panel.appendChild(h('div', { class: 'panel-body' }, [this.fitDebug]));
  }

  private buildRightPanel(panel: HTMLElement): void {
    panel.appendChild(sectionHeader('平滑表现', '只沿着这些面组焊接法线'));
    const smoothEnable = toggle('启用平滑', this.state.smoothing.enabled, (v: boolean) => {
      this.state.smoothing.enabled = v;
      this.rebuild();
    });
    smoothEnable.root.dataset.test = 'smooth-enable';
    const angle = sliderRow({
      label: '折痕角',
      min: 0,
      max: 90,
      step: 1,
      value: this.state.smoothing.angleDeg,
      onInput: (v: number) => {
        this.state.smoothing.angleDeg = v;
        this.rebuild(false);
      },
      format: (v: number) => `${v.toFixed(0)}°`,
    });
    angle.input.dataset.test = 'smooth-angle';
    const pair = (label: string, key: 'lidChamfer' | 'chamferWall' | 'wallLid') => {
      const t = toggle(label, this.state.smoothing[key], (v: boolean) => {
        this.state.smoothing[key] = v;
        this.rebuild();
      });
      t.root.dataset.test = `smooth-${key}`;
      return t.root;
    };
    panel.appendChild(h('div', { class: 'panel-body stack' }, [
      smoothEnable.root,
      angle.root,
      h('div', { class: 'pair-grid' }, [pair('盖 ↔ 倒角', 'lidChamfer'), pair('倒角 ↔ 直边', 'chamferWall'), pair('直边 ↔ 盖', 'wallLid')]),
    ]));

    panel.appendChild(sectionHeader('光源与盖心亮度', '改光源检查平盖中心是否被边缘法线带偏'));
    const az = sliderRow({
      label: '光源方位',
      min: 0,
      max: 360,
      step: 1,
      value: this.state.light.azimuthDeg,
      onInput: (v: number) => {
        this.state.light.azimuthDeg = v;
        this.sceneHost.setLight(this.state.light);
        this.updateProbe();
      },
      format: (v: number) => `${v.toFixed(0)}°`,
    });
    const el = sliderRow({
      label: '光源高度',
      min: -10,
      max: 90,
      step: 1,
      value: this.state.light.elevationDeg,
      onInput: (v: number) => {
        this.state.light.elevationDeg = v;
        this.sceneHost.setLight(this.state.light);
        this.updateProbe();
      },
      format: (v: number) => `${v.toFixed(0)}°`,
    });
    const inten = sliderRow({
      label: '亮度',
      min: 0.2,
      max: 2.5,
      step: 0.01,
      value: this.state.light.intensity,
      onInput: (v: number) => {
        this.state.light.intensity = v;
        this.sceneHost.setLight(this.state.light);
        this.updateProbe();
      },
      format: (v: number) => v.toFixed(2),
    });
    az.input.dataset.test = 'light-az';
    el.input.dataset.test = 'light-el';
    inten.input.dataset.test = 'light-intensity';
    const naive = toggle('故意把盖心并进边缘法线（对照）', this.state.smoothing.averageCapCentre, (v: boolean) => {
      this.state.smoothing.averageCapCentre = v;
      this.rebuild(false);
    });
    naive.root.dataset.test = 'smooth-naive-centre';
    panel.appendChild(h('div', { class: 'panel-body stack' }, [az.root, el.root, inten.root, naive.root, this.probeDebug]));

    panel.appendChild(sectionHeader('短边截面与导出', '选一条短边看原尺寸与可用倒角'));
    panel.appendChild(h('div', { class: 'panel-body small-note' }, [h('span', { text: '候选短边：' })]));
    panel.appendChild(this.edgePicker);
    const endToggle = toggle('截面看下盖', this.state.sectionEnd === 'lower', (v: boolean) => {
      this.state.sectionEnd = v ? 'lower' : 'upper';
      this.updateEdgeSection();
      this.sceneHost.setEdgeHighlight(this.state.selectedEdge, this.state.sectionEnd);
    });
    endToggle.root.dataset.test = 'section-end-lower';
    const planeToggle = toggle('在 3D 里显示切面', this.state.showSectionPlane, (v: boolean) => {
      this.state.showSectionPlane = v;
      this.sceneHost.setSectionVisible(v);
    });
    planeToggle.root.dataset.test = 'section-plane-toggle';
    panel.appendChild(
      h('div', { class: 'panel-body stack' }, [endToggle.root, planeToggle.root, this.sectionView.element]),
    );

    const exportBtn = button('导出当前网格 JSON', () => this.exportMesh(), { primary: true });
    exportBtn.dataset.test = 'export-button';
    const importInput = h('input', { type: 'file', accept: '.json,application/json', class: 'file-input' });
    importInput.dataset.test = 'import-input';
    importInput.addEventListener('change', () => {
      const file = importInput.files?.[0];
      if (file) void this.importMesh(file);
      importInput.value = '';
    });
    const importBtn = button('重新打开导出模型', () => importInput.click());
    importBtn.dataset.test = 'import-button';
    const verifyBtn = button('核对封闭性', () => this.showClosureReport());
    verifyBtn.dataset.test = 'verify-button';
    panel.appendChild(h('div', { class: 'panel-body stack' }, [h('div', { class: 'btn-row' }, [exportBtn, importBtn, verifyBtn]), importInput, this.importMessageEl, this.exportDebug]));
  }

  // ------------------------------------------------------------------- events

  private setViewMode(mode: ViewMode): void {
    this.state.viewMode = mode;
    this.sceneHost.setViewMode(mode, this.state.hardEdges);
  }

  private topView(): void {
    this.sceneHost.topView();
  }

  private isoView(): void {
    this.sceneHost.isoView();
  }

  /** Move the camera onto one corner so lid, chamfer and wall are all visible. */
  private zoomCorner(vertex: number): void {
    this.sceneHost.frameCorner(vertex);
  }

  private setHeight(v: number): void {
    this.state.height = v;
    this.planView.setHeight(v);
    this.rebuild();
  }

  private loadPreset(id: string): void {
    const preset = presetById(id);
    if (!preset) return;
    this.state.presetId = id;
    this.state.height = preset.height;
    this.state.upper = { ...preset.upper };
    this.state.lower = { ...preset.lower };
    const v = this.state.profile.reset(preset.points);
    if (!v.ok) {
      this.pushImportMessage('内置样式数据无效。', 'bad');
      return;
    }
    this.state.selectedEdge = null;
    this.planView.setHeight(preset.height);
    this.syncInputs();
    // A new preset is a different object, so reframe instead of keeping the
    // old camera placement.
    this.rebuild(false);
    this.planView.fitTo(preset.points);
  }

  private resetPreset(): void {
    this.loadPreset(this.state.presetId);
  }

  private beginDrag(index: number): void {
    this.state.profile.beginDrag(index, {
      upperWidth: this.state.upper.width,
      lowerWidth: this.state.lower.width,
    });
  }

  private moveCorner(_index: number, p: Vec2): void {
    this.state.profile.dragTo(p, {
      upperWidth: this.state.upper.width,
      lowerWidth: this.state.lower.width,
    });
    // The live preview only follows a *valid* candidate; an invalid one leaves
    // the model on screen untouched, which is the requirement.
    this.rebuild();
  }

  private endDrag(): void {
    this.state.profile.endDrag();
    this.rebuild();
  }

  private selectEdge(edge: number): void {
    this.state.selectedEdge = edge;
    this.sceneHost.setEdgeHighlight(this.state.showSectionPlane ? edge : null, this.state.sectionEnd);
    this.sceneHost.setSelectedEdge(edge);
    this.updateEdgeSection();
    this.refreshPlan();
  }

  // ------------------------------------------------------------------ rebuild

  private rebuild(keepCamera = true): void {
    // Build from the preview outline: the committed shape, or the live drag
    // candidate while that candidate validates. Never from an invalid shape.
    const outline = this.state.profile.previewPoints;
    const validation = validateProfile(outline, {
      upperWidth: this.state.upper.width,
      lowerWidth: this.state.lower.width,
    });
    if (!validation.ok) {
      this.refreshAll();
      return;
    }
    const poly = analyzePolygon(validation.points);
    const fit: ChamferFit = computeFit(poly, this.state.height, this.state.upper, this.state.lower);
    const model = buildModel(poly, this.state.height, fit);
    this.state.lastValidModel = model;
    this.sceneHost.setSmoothing(this.state.smoothing);
    this.sceneHost.setModel(model, keepCamera);
    this.sceneHost.setViewMode(this.state.viewMode, this.state.hardEdges, this.state.chamferWire);
    // Highlight band + section plane follow the selected edge and end.
    this.sceneHost.setSelectedEdge(this.state.selectedEdge);
    this.sceneHost.setSectionVisible(this.state.showSectionPlane);
    this.sceneHost.setEdgeHighlight(this.state.selectedEdge, this.state.sectionEnd);
    this.refreshAll();
  }

  private refreshAll(): void {
    this.refreshPlan();
    this.updateFitReadout();
    this.updateProbe();
    this.updateEdgePicker();
    this.updateEdgeSection();
    this.refreshIssues();
    this.updateExportReadout();
    this.refreshCornerOptions();
  }

  private refreshPlan(): void {
    const st = this.state.profile.state;
    const model = this.state.lastValidModel;
    // While a valid drag is live the outline drawn is the preview; after a
    // rejected release the preview is the rollback shape and the rejected
    // candidate stays on screen in red.
    const base = st.dragging !== null && !st.rejected ? st.preview : st.committed;
    this.planView.setState({
      committed: base,
      candidate: st.rejected ? st.candidate : st.preview,
      issues: st.issues,
      dragging: st.dragging,
      rejected: st.rejected,
      model,
      selectedEdge: this.state.selectedEdge,
      highlighted: model?.clampedEdges ?? [],
    });
  }

  private refreshIssues(): void {
    clear(this.issueList);
    const live = this.state.profile.state.issues;
    if (live.length) {
      this.issueList.appendChild(h('li', { class: 'issue issue-bad' }, [`轮廓无效，已保留上一版模型：${live[0].message}`]));
      for (const extra of live.slice(1)) this.issueList.appendChild(h('li', { class: 'issue issue-bad' }, [extra.message]));
    }
    const model = this.state.lastValidModel;
    if (model.fit.upper.clamped) {
      const why = model.fit.upper.heightClamped ? '受拉伸高度限制' : `受短边 #${model.fit.upper.clampedEdges.join(', #')} 限制`;
      this.issueList.appendChild(
        h('li', { class: 'issue issue-warn', 'data-test': 'upper-clamp' }, [
          `上盖请求倒角 ${model.fit.upper.requested.toFixed(3)} mm 不够容纳，已收窄到 ${model.fit.upper.effective.toFixed(3)} mm（${why}）。`,
        ]),
      );
    }
    if (model.fit.lower.clamped) {
      const why = model.fit.lower.heightClamped ? '受拉伸高度限制' : `受短边 #${model.fit.lower.clampedEdges.join(', #')} 限制`;
      this.issueList.appendChild(
        h('li', { class: 'issue issue-warn', 'data-test': 'lower-clamp' }, [
          `下盖请求倒角 ${model.fit.lower.requested.toFixed(3)} mm 不够容纳，已收窄到 ${model.fit.lower.effective.toFixed(3)} mm（${why}）。`,
        ]),
      );
    }
    if (!live.length && !model.fit.upper.clamped && !model.fit.lower.clamped) {
      this.issueList.appendChild(h('li', { class: 'issue issue-ok' }, ['轮廓可用，请求的倒角宽度都放得下。']));
    }
  }

  private updateFitReadout(): void {
    const model = this.state.lastValidModel;
    const lines = describeFit(model.fit);
    const counts = partTriangleCounts(model.mesh);
    lines.push(
      `三角形：${Object.entries(counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(' · ')}`,
    );
    lines.push(`轮廓边长：${model.profile.edgeLengths.map((l, i) => `#${i}=${l.toFixed(2)}`).join(' ')}`);
    this.fitDebug.textContent = lines.join('\n');
  }

  private updateProbe(): void {
    clear(this.probeDebug);
    const rm = buildRenderMesh(this.state.lastValidModel, this.state.smoothing);
    const from = this.lightVector();
    for (const end of ['upper', 'lower'] as const) {
      const p = rm.probes[end];
      const row = h('div', { class: 'probe-row', 'data-test': `probe-${end}` }, []);
      row.appendChild(h('span', { class: 'probe-name', text: end === 'upper' ? '上盖中心' : '下盖中心' }));
      row.appendChild(h('span', { class: 'probe-val', text: `法线偏角 ${p.tiltDeg.toFixed(2)}° · 亮度 ${(lambert(p.used, from) * this.state.light.intensity).toFixed(3)}` }));
      this.probeDebug.appendChild(row);
    }
    const idealU = rm.probes.upper.ideal;
    const brightnessIdeal = lambert(idealU, from) * this.state.light.intensity;
    this.probeDebug.appendChild(
      h('div', { class: 'probe-note', 'data-test': 'probe-note' }, [
        `理想平盖上表面亮度 ${brightnessIdeal.toFixed(3)}；法线偏角非 0 说明盖心被边缘法线带偏了。`,
      ]),
    );
  }

  private lightVector(): [number, number, number] {
    const az = (this.state.light.azimuthDeg * Math.PI) / 180;
    const el = (this.state.light.elevationDeg * Math.PI) / 180;
    return [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
  }

  private updateEdgePicker(): void {
    clear(this.edgePicker);
    const model = this.state.lastValidModel;
    const cands = candidateEdges(model.profile, 6);
    for (const { edge, length } of cands) {
      const btn = h('button', {
        type: 'button',
        class: this.state.selectedEdge === edge ? 'chip chip-active' : 'chip',
        'data-test': `edge-chip-${edge}`,
        text: `#${edge} ${length.toFixed(2)} mm`,
      });
      btn.addEventListener('click', () => this.selectEdge(edge));
      this.edgePicker.appendChild(btn);
    }
    if (this.state.selectedEdge === null && cands.length) this.selectEdge(cands[0].edge);
    else this.updateEdgeSection();
  }

  private updateEdgeSection(): void {
    if (this.state.selectedEdge === null) return;
    const model = this.state.lastValidModel;
    const info = edgeSectionInfo(model.profile, this.state.selectedEdge, model.fit, this.state.sectionEnd);
    const turns = model.profile.interiorAngles;
    const n = model.profile.points.length;
    this.sectionView.render(info, {
      edge: this.state.selectedEdge,
      fit: model.fit,
      end: this.state.sectionEnd,
      length: info.length,
      endTurns: [turns[info.edge], turns[(info.edge + 1) % n]],
    });
  }

  private refreshCornerOptions(): void {
    const sel = this.root.querySelector('[data-test="corner-select"]') as HTMLSelectElement | null;
    if (!sel) return;
    const count = this.state.lastValidModel.profile.points.length;
    if (sel.options.length === count) return;
    const keep = Number(sel.value) || 0;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    for (let i = 0; i < count; i++) sel.appendChild(h('option', { value: String(i), text: `角 #${i}` }));
    sel.value = String(Math.min(keep, count - 1));
  }

  private updateExportReadout(): void {
    const model = this.state.lastValidModel;
    const counts = partTriangleCounts(model.mesh);
    this.exportDebug.textContent = `当前网格 ${model.mesh.indices.length / 3} 三角形 · 上盖倒角 ${counts[PART_LABELS[PART.upperChamfer]]} · 下盖倒角 ${counts[PART_LABELS[PART.lowerChamfer]]}`;
  }

  // ------------------------------------------------------------- import/export

  private exportMesh(): void {
    const text = exportToJson({
      model: this.state.lastValidModel,
      upper: this.state.upper,
      lower: this.state.lower,
      smoothing: this.state.smoothing,
      selectedEdge: this.state.selectedEdge ?? 0,
    });
    downloadText(`chamfer-${this.state.presetId}.json`, text);
    this.pushImportMessage('已导出 JSON（含上下盖、倒角配置与网格）。', 'ok');
  }

  private async importMesh(file: File): Promise<void> {
    let text = '';
    try {
      text = await file.text();
    } catch (e) {
      this.pushImportMessage(`读取文件失败：${(e as Error).message}`, 'bad');
      return;
    }
    const result = importExportJson(text);
    if (!result.ok || !result.model || !result.payload) {
      this.pushImportMessage(`导入失败：${result.errors.join('；')}`, 'bad');
      return;
    }
    const payload = result.payload;
    this.state.height = payload.profile.height;
    this.state.upper = { ...payload.upper };
    this.state.lower = { ...payload.lower };
    this.state.smoothing = { ...payload.smoothing };
    this.state.selectedEdge = payload.selectedEdge;
    this.state.profile.reset(payload.profile.points);
    this.state.lastValidModel = result.model;
    this.syncInputs();
    this.rebuild(false);
    const warn = result.warnings.length ? ` 注意：${result.warnings.join('；')}` : '';
    this.pushImportMessage(
      `导入成功：上下盖倒角都已恢复，网格与文件${result.meshVerified ? '一致' : '不一致（已用重建网格'}${result.meshVerified ? '' : '）'}。${warn}`,
      result.meshVerified ? 'ok' : 'warn',
    );
  }

  /** Live closure + volume check on the mesh currently on screen. */
  private showClosureReport(): void {
    const model = this.state.lastValidModel;
    const closed = checkClosed(model.mesh);
    const volume = checkVolume(model);
    const parts = partTriangleCounts(model.mesh);
    const bothLids = (parts[PART_LABELS[PART.upperChamfer]] ?? 0) > 0 && (parts[PART_LABELS[PART.lowerChamfer]] ?? 0) > 0;
    const ok = closed.ok && volume.ok;
    const msg =
      `${closed.ok ? '封闭' : `未封闭（${closed.unpaired.length} 条半边不配对）`} · ${volume.detail} · 上下盖倒角三角形${bothLids ? '齐全' : '不全'}。` +
      `也可以离线复查：npm run verify。`;
    this.pushImportMessage(msg, ok ? 'ok' : 'bad');
  }

  private pushImportMessage(text: string, tone: 'ok' | 'warn' | 'bad'): void {
    clear(this.importMessageEl);
    const cls = tone === 'ok' ? 'msg-ok' : tone === 'warn' ? 'msg-warn' : 'msg-bad';
    this.importMessageEl.appendChild(badge(tone === 'ok' ? '完成' : tone === 'warn' ? '注意' : '失败', tone));
    this.importMessageEl.appendChild(h('span', { class: cls, text }));
  }

  private syncInputs(): void {
    this.planView.setHeight(this.state.height);
    const upW = this.root.querySelector('[data-test="upper-width"]') as HTMLInputElement | null;
    const upS = this.root.querySelector('[data-test="upper-segments"]') as HTMLInputElement | null;
    const loW = this.root.querySelector('[data-test="lower-width"]') as HTMLInputElement | null;
    const loS = this.root.querySelector('[data-test="lower-segments"]') as HTMLInputElement | null;
    if (upW) upW.value = String(this.state.upper.width);
    if (upS) upS.value = String(this.state.upper.segments);
    if (loW) loW.value = String(this.state.lower.width);
    if (loS) loS.value = String(this.state.lower.segments);
  }
}

export function createApp(root: HTMLElement): App {
  return new App(root);
}

export type { Vec2 };
