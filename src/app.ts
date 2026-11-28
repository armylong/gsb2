import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import GUI, { type Controller } from 'lil-gui';

import {
  computeSigma,
  linearToSRGB,
  traceThroughPoint,
  type SlabConfig,
} from './physics';
import { createFloorMaterial } from './materials';
import { SlabRuntime } from './slabs';
import { SampleManager, type Sample } from './samples';
import { PRESETS, type Preset, type SlabId } from './presets';
import { runVerify, type VerifyReport } from './verify';
import { capturePair, savePair } from './capture';

const SLAB_IDS: SlabId[] = ['A', 'B', 'C'];
const READOUT_INTERVAL_MS = 200;

export class App {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly orbit: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly rt: THREE.WebGLRenderTarget;
  /**
   * 8 位归一化线性目标，专供像素核对读回：readPixels 得到 0–1 线性值，
   * 不依赖 HalfFloat 读回的扩展支持；量化误差 ≤1/255，小于核对容差。
   */
  private readonly rtVerify: THREE.WebGLRenderTarget;
  private readonly postScene = new THREE.Scene();
  private readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  private readonly slabs = new Map<SlabId, SlabConfig>();
  private readonly runtimes = new Map<SlabId, SlabRuntime>();
  private readonly samples: SampleManager;
  private gui!: GUI;
  private slabControllers = new Map<string, Controller[]>();
  private presetCtrl!: Controller;
  private readonly guiRoot: HTMLElement;
  private readonly readoutBody: HTMLElement;
  private readonly verifyBody: HTMLElement;
  private readonly labelsRoot: HTMLElement;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly floor: THREE.Mesh;
  private readonly params = {
    preset: PRESETS[0].name,
    thicknessCompare: 2,
    lockCamera: false,
  };
  private lastReadout = 0;
  private lastReport: VerifyReport | null = null;
  private lastReportAt = '';
  /** 保存的对照视角（截图/核对时可一键恢复，保证正常图与对照图同视角） */
  private savedView: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      preserveDrawingBuffer: true, // 截图 toDataURL 与读回需要
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.autoClear = true;
    this.scene.background = new THREE.Color(0x101318);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
    this.camera.position.set(3.0, 5.6, 3.4);

    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.maxPolarAngle = Math.PI / 2 - 0.02; // 不钻到地板下面
    this.orbit.target.set(0, 1.2, 0);

    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !(e.value as boolean) && !this.params.lockCamera;
    });
    this.scene.add(this.gizmo);

    // 线性半浮点离屏缓冲：所有乘法混合在光线性空间完成
    this.rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
    });
    this.rtVerify = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
    });
    this.setupPostPass();

    // 地板
    this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(40, 40),
      createFloorMaterial(),
    );
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.name = 'floor';
    this.scene.add(this.floor);

    // 样板
    for (const id of SLAB_IDS) {
      const anchor = new THREE.Object3D();
      anchor.name = `anchor-${id}`;
      this.scene.add(anchor);
      const cfg: SlabConfig = {
        id,
        name: `样板 ${id}`,
        enabled: false,
        color: '#ffffff',
        strength: 0.5,
        dRef: 1,
        thickness: 0.6,
        width: 3,
        depth: 3,
        anchor,
        sigma: new THREE.Vector3(),
      };
      cfg.sigma.copy(computeSigma(cfg.color, cfg.strength, cfg.dRef));
      this.slabs.set(id, cfg);
      const runtime = new SlabRuntime(cfg);
      this.runtimes.set(id, runtime);
    }

    this.labelsRoot = document.getElementById('labels')!;
    this.samples = new SampleManager(this.camera, this.labelsRoot);
    this.scene.add(this.samples.root);
    this.samples.setSlabs([...this.slabs.values()]);
    this.samples.onSelectionChange = () => this.renderReadouts(true);

    this.guiRoot = document.getElementById('gui-root')!;
    this.readoutBody = document.getElementById('readout-body')!;
    this.verifyBody = document.getElementById('verify-body')!;

    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
    this.onResize();
    this.buildGui();
    this.applyPreset(PRESETS[0]);
  }

  // ---------------- 渲染管线 ----------------

  private setupPostPass(): void {
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: { tMap: { value: this.rt.texture } },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = vec4(position.xy, 0.0, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          varying vec2 vUv;
          uniform sampler2D tMap;
          vec3 lin2s(vec3 c) {
            vec3 lo = c * 12.92;
            vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
            return mix(lo, hi, step(vec3(0.0031308), c));
          }
          void main() {
            vec3 c = texture2D(tMap, vUv).rgb;
            gl_FragColor = vec4(lin2s(clamp(c, 0.0, 1.0)), 1.0);
          }
        `,
      }),
    );
    this.postScene.add(quad);
  }

  private onResize = (): void => {
    const parent = this.renderer.domElement.parentElement!;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.rt.setSize(Math.round(w * pr), Math.round(h * pr));
    this.rtVerify.setSize(Math.round(w * pr), Math.round(h * pr));
  };

  start(): void {
    this.renderer.setAnimationLoop(this.tick);
  }

  private readonly tick = (): void => {
    this.orbit.update();
    for (const rt of this.runtimes.values()) rt.update();
    this.samples.refresh();

    this.renderer.setRenderTarget(this.rt);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCamera);

    const now = performance.now();
    if (now - this.lastReadout > READOUT_INTERVAL_MS) {
      this.lastReadout = now;
      this.renderReadouts(false);
    }
  };

  // ---------------- 交互 ----------------

  private downPos = new THREE.Vector2();

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.downPos.set(e.clientX, e.clientY);
    window.addEventListener('pointerup', this.onPointerUp, { once: true });
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const moved = this.downPos.distanceTo(new THREE.Vector2(e.clientX, e.clientY));
    if (moved > 5) return; // 拖拽 gizmo / 视角，不做拾取

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    if (e.altKey) {
      // Alt+点击底板：添加取样点
      const hit = this.raycaster.intersectObject(this.floor, false)[0];
      if (hit) {
        this.samples.add(hit.point);
        this.renderReadouts(true);
      }
      return;
    }

    // 先选取样点，再选样板
    const sampleHits = this.raycaster.intersectObjects(this.samples.root.children, true);
    const sampleHit = sampleHits.find((h) => this.findSampleId(h.object) !== null);
    if (sampleHit) {
      const id = this.findSampleId(sampleHit.object);
      this.samples.select(id);
      return;
    }

    const slabMeshes: THREE.Object3D[] = [];
    for (const rt of this.runtimes.values()) {
      if (rt.config.enabled) slabMeshes.push(rt.mesh);
    }
    const slabHit = this.raycaster.intersectObjects(slabMeshes, false)[0];
    if (slabHit) {
      const id = slabHit.object.userData.slabId as SlabId;
      this.selectSlab(id);
    }
  };

  private findSampleId(obj: THREE.Object3D): string | null {
    let o: THREE.Object3D | null = obj;
    while (o) {
      if (typeof o.userData.sampleId === 'string') return o.userData.sampleId as string;
      o = o.parent;
    }
    return null;
  }

  private selectSlab(id: SlabId): void {
    const cfg = this.slabs.get(id)!;
    this.gizmo.attach(cfg.anchor);
    this.samples.select(null);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      this.gizmo.detach();
      this.samples.select(null);
    }
    if (e.key.toLowerCase() === 'w' && !this.isTyping(e)) this.gizmo.setMode('translate');
    if (e.key.toLowerCase() === 'r' && !this.isTyping(e)) this.gizmo.setMode('rotate');
    if (e.key.toLowerCase() === 'd' && !this.isTyping(e)) this.samples.selected && this.samples.remove(this.samples.selected.id);
  };

  private isTyping(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
  }

  // ---------------- GUI ----------------

  private buildGui(): void {
    this.gui = new GUI({ container: this.guiRoot, title: '场景控制' });
    const presetNames = PRESETS.map((p) => p.name);

    const sceneFolder = this.gui.addFolder('场景与视角');
    this.presetCtrl = sceneFolder
      .add(this.params, 'preset', presetNames)
      .name('示例场景')
      .onChange((name: string) => {
        const p = PRESETS.find((x) => x.name === name);
        if (p) this.applyPreset(p);
      });
    sceneFolder.add(this, 'swapAB').name('交换 A/B 前后位置');
    sceneFolder.add(this, 'viewTop').name('正视图（俯视）');
    sceneFolder.add(this, 'viewOblique').name('斜视图（对照视角）');
    sceneFolder.add(this, 'viewSaveCurrent').name('保存当前视角为对照视角');
    sceneFolder.add(this, 'viewRestore').name('恢复保存的对照视角');
    sceneFolder
      .add(this.params, 'lockCamera')
      .name('锁定视角（禁止旋转/平移）')
      .onChange((v: boolean) => {
        this.orbit.enabled = !v;
      });
    sceneFolder
      .add(this.params, 'thicknessCompare', 1, 4, 0.5)
      .name('对照图厚度倍率');
    sceneFolder
      .add(this, 'captureShots')
      .name('保存正常图+厚度对照图');
    sceneFolder.add(this, 'runLocalVerify').name('运行正视/斜视核对');
    sceneFolder.open();

    for (const id of SLAB_IDS) {
      const cfg = this.slabs.get(id)!;
      const f = this.gui.addFolder(`样板 ${id}`);
      const controllers: Controller[] = [];
      const track = (c: Controller): Controller => {
        controllers.push(c);
        return c;
      };
      track(f.add(cfg, 'enabled').name('启用').onChange(() => this.afterSlabChanged(cfg)));
      track(f.addColor(cfg, 'color').name('颜色').onChange(() => this.afterSlabChanged(cfg)));
      track(
        f.add(cfg, 'strength', 0.02, 0.98, 0.01).name('吸收强度(参考厚度透过率)').onChange(() => this.afterSlabChanged(cfg)),
      );
      track(f.add(cfg, 'dRef', 0.2, 3, 0.05).name('参考厚度 dRef').onChange(() => this.afterSlabChanged(cfg)));
      track(
        f.add(cfg, 'thickness', 0.05, 3, 0.01).name('实际厚度').onChange(() => this.afterGeometryChanged(cfg)),
      );
      track(f.add(cfg, 'width', 0.5, 8, 0.05).name('宽 X').onChange(() => this.afterGeometryChanged(cfg)));
      track(f.add(cfg, 'depth', 0.5, 8, 0.05).name('深 Z').onChange(() => this.afterGeometryChanged(cfg)));
      f.add(
        { select: () => this.selectSlab(id) },
        'select',
      ).name('选中并使用 gizmo 移动/旋转');
      f.close();
      this.slabControllers.set(id, controllers);
    }
  }

  private afterSlabChanged(cfg: SlabConfig): void {
    cfg.sigma.copy(computeSigma(cfg.color, cfg.strength, cfg.dRef));
    this.samples.setSlabs([...this.slabs.values()]);
    this.renderReadouts(true);
  }

  private afterGeometryChanged(cfg: SlabConfig): void {
    this.runtimes.get(cfg.id as SlabId)?.rebuildGeometry();
    this.renderReadouts(true);
  }

  private refreshSlabGui(id: SlabId): void {
    for (const c of this.slabControllers.get(id) ?? []) c.updateDisplay();
  }

  // ---------------- 预设 / 视角 ----------------

  private applyPreset(preset: Preset): void {
    this.gizmo.detach();
    for (const ps of preset.slabs) {
      const cfg = this.slabs.get(ps.id)!;
      cfg.enabled = ps.enabled;
      cfg.color = ps.color;
      cfg.strength = ps.strength;
      cfg.dRef = ps.dRef;
      cfg.thickness = ps.thickness;
      cfg.width = ps.width;
      cfg.depth = ps.depth;
      cfg.anchor.position.set(...ps.position);
      cfg.anchor.rotation.set(0, ps.rotationY, 0);
      cfg.anchor.updateMatrixWorld(true);
      cfg.sigma.copy(computeSigma(cfg.color, cfg.strength, cfg.dRef));
      this.runtimes.get(ps.id)?.rebuildGeometry();
      this.refreshSlabGui(ps.id);
    }
    this.samples.setSlabs([...this.slabs.values()]);
    this.samples.clear();
    for (const [x, z] of preset.samples) {
      this.samples.add(new THREE.Vector3(x, 0, z));
    }
    this.camera.position.set(...preset.cameraPos);
    this.orbit.target.set(...preset.cameraTarget);
    this.camera.lookAt(this.orbit.target);
    this.params.preset = preset.name;
    this.presetCtrl.updateDisplay();
    this.renderReadouts(true);
  }

  /** 交换 A、B 的空间位姿；覆盖与长度相同的取样读数应保持 */
  swapAB(): void {
    const a = this.slabs.get('A')!;
    const b = this.slabs.get('B')!;
    if (!a.enabled || !b.enabled) {
      this.flashVerify('请先同时启用样板 A 和 B 再交换。');
      return;
    }
    const p = a.anchor.position.clone();
    const q = a.anchor.quaternion.clone();
    a.anchor.position.copy(b.anchor.position);
    a.anchor.quaternion.copy(b.anchor.quaternion);
    b.anchor.position.copy(p);
    b.anchor.quaternion.copy(q);
    a.anchor.updateMatrixWorld(true);
    b.anchor.updateMatrixWorld(true);
    this.renderReadouts(true);
  }

  viewTop(): void {
    this.setView(new THREE.Vector3(0, 9, 0.001), new THREE.Vector3(0, 0, 0));
  }

  viewOblique(): void {
    this.setView(new THREE.Vector3(3.0, 5.6, 3.4), new THREE.Vector3(0, 1.4, 0));
  }

  viewSaveCurrent(): void {
    this.savedView = {
      pos: this.camera.position.clone(),
      target: this.orbit.target.clone(),
    };
    const p = this.savedView.pos;
    const t = this.savedView.target;
    this.flashVerify(
      `已保存对照视角：eye=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})，` +
        `target=(${t.x.toFixed(2)}, ${t.y.toFixed(2)}, ${t.z.toFixed(2)})。` +
        `截图与核对前可点「恢复保存的对照视角」保证同视角。`,
    );
  }

  viewRestore(): void {
    if (!this.savedView) {
      this.flashVerify('尚未保存对照视角，请先点「保存当前视角为对照视角」。');
      return;
    }
    this.setView(this.savedView.pos.clone(), this.savedView.target.clone());
    this.flashVerify('已恢复到保存的对照视角。');
  }

  private setView(pos: THREE.Vector3, target: THREE.Vector3): void {
    this.camera.position.copy(pos);
    this.orbit.target.copy(target);
    this.camera.lookAt(target);
    this.renderReadouts(true);
  }

  // ---------------- 截图与核对 ----------------

  captureShots(): void {
    const pair = capturePair({
      renderer: this.renderer,
      scene: this.scene,
      postScene: this.postScene,
      postCamera: this.postCamera,
      renderTarget: this.rt,
      camera: this.camera,
      slabs: [...this.slabs.values()],
      runtimes: this.runtimes,
      factor: this.params.thicknessCompare,
    });
    savePair(pair, this.params.preset.replace(/[\\s·]/g, '-'));
    this.flashVerify(
      `已保存两张 PNG（同一视角，厚度 ×${this.params.thicknessCompare} 对照）。`,
    );
  }

  /**
   * 仅供像素核对的渲染：隐藏取样标记/观察线与 gizmo，
   * 渲染到 8 位归一化线性目标，避免调试图元污染读回像素。
   */
  private renderForReadback(): void {
    const samplesVisible = this.samples.root.visible;
    const gizmoVisible = this.gizmo.visible;
    this.samples.root.visible = false;
    this.gizmo.visible = false;
    this.renderer.setRenderTarget(this.rtVerify);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.samples.root.visible = samplesVisible;
    this.gizmo.visible = gizmoVisible;
  }

  runLocalVerify(): void {
    const pr = this.renderer.getPixelRatio();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const sampleScreen = this.samples.list.map((s) => {
      const ndc = s.point.clone().project(this.camera);
      return {
        id: s.id,
        x: (ndc.x * 0.5 + 0.5) * rect.width * pr,
        y: (-ndc.y * 0.5 + 0.5) * rect.height * pr,
        trace: s.trace ?? traceThroughPoint(this.camera, s.point, [...this.slabs.values()]),
      };
    });

    // 先保证线性读回目标是当前帧（UByte 归一化，读回即 0–1 线性值；
    // 隐藏取样标记与 gizmo，避免调试图元污染像素）
    this.renderForReadback();
    this.renderer.render(this.postScene, this.postCamera);

    const report = runVerify({
      slabs: [...this.slabs.values()],
      camera: this.camera,
      renderTarget: this.rtVerify,
      renderer: this.renderer,
      sampleScreen,
    });
    this.lastReport = report;
    this.lastReportAt = new Date().toLocaleTimeString();
    this.renderVerify();
  }

  private flashVerify(text: string): void {
    this.lastReport = null;
    this.verifyBody.classList.remove('muted');
    this.verifyBody.textContent = text;
  }

  private renderVerify(): void {
    if (!this.lastReport) return;
    this.verifyBody.classList.remove('muted');
    const head = document.createElement('div');
    head.innerHTML =
      `<span class="${this.lastReport.allPass ? 'verify-ok' : 'verify-bad'}">` +
      `${this.lastReport.allPass ? '全部通过 ✓' : '存在未通过项 ✗'}</span>` +
      ` <span class="muted">${this.lastReportAt}</span>`;
    this.verifyBody.replaceChildren(head);
    for (const c of this.lastReport.cases) {
      const row = document.createElement('div');
      row.className = 'verify-row';
      const name = document.createElement('span');
      name.textContent = (c.pass ? '✓ ' : '✗ ') + c.name;
      name.className = c.pass ? 'verify-ok' : 'verify-bad';
      const detail = document.createElement('span');
      detail.className = 'mono muted';
      detail.textContent = c.detail.split('\n')[0];
      row.append(name, detail);
      this.verifyBody.appendChild(row);
      const lines = c.detail.split('\n');
      for (const line of lines.slice(1)) {
        const sub = document.createElement('div');
        sub.className = 'mono muted';
        sub.style.paddingLeft = '14px';
        sub.textContent = line;
        this.verifyBody.appendChild(sub);
      }
    }
  }

  // ---------------- 读数面板 ----------------

  private renderReadouts(structural: boolean): void {
    const list = this.samples.list;
    if (list.length === 0) {
      this.readoutBody.className = 'muted';
      this.readoutBody.textContent = '尚无取样点（Alt+点击底板添加）';
      return;
    }
    this.readoutBody.className = '';
    if (structural) this.readoutBody.replaceChildren();

    for (const s of list) {
      let card = document.getElementById(`card-${s.id}`);
      if (!card) {
        card = document.createElement('div');
        card.id = `card-${s.id}`;
        card.className = 'sample-card';
        this.readoutBody.appendChild(card);
      }
      card.classList.toggle('selected', this.samples.selectedId === s.id);
      card.innerHTML = this.buildCardHtml(s);
      const del = card.querySelector<HTMLButtonElement>('button[data-del]');
      del?.addEventListener('click', () => this.samples.remove(s.id));
      const sel = card.querySelector<HTMLButtonElement>('button[data-sel]');
      sel?.addEventListener('click', () => this.samples.select(s.id));
    }
    // 移除已删除取样点的卡片
    const ids = new Set(list.map((s) => s.id));
    for (const child of [...this.readoutBody.children]) {
      if (child.id && !ids.has(child.id.replace('card-', ''))) child.remove();
    }
  }

  private buildCardHtml(s: Sample): string {
    const tr = s.trace;
    if (!tr) return `<div class="muted">${s.id} 追踪中…</div>`;
    const totalL = tr.segments.reduce((a, x) => a + x.length, 0);
    const rgb = tr.colorSRGB;
    const swatch = `rgb(${Math.round(linearToSRGB(rgb.x) * 255)},${Math.round(
      linearToSRGB(rgb.y) * 255,
    )},${Math.round(linearToSRGB(rgb.z) * 255)})`;

    const rows = tr.segments.length
      ? tr.segments
          .map((seg) => {
            const t = seg.transmittance;
            return `<tr>
              <td>${seg.slabName}${seg.eyeInside ? ' <em>(眼点在内)</em>' : ''}</td>
              <td>${seg.length.toFixed(3)}</td>
              <td>(${t.x.toFixed(3)}, ${t.y.toFixed(3)}, ${t.z.toFixed(3)})</td>
              <td>(${seg.enter.x.toFixed(2)}, ${seg.enter.y.toFixed(2)}, ${seg.enter.z.toFixed(2)})<br>
                  (${seg.exit.x.toFixed(2)}, ${seg.exit.y.toFixed(2)}, ${seg.exit.z.toFixed(2)})</td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="4" class="muted">未穿过任何材料，保留底板原样</td></tr>`;

    return `
      <div class="sc-head">
        <span class="swatch" style="background:${swatch}"></span>
        <span class="sc-name">${s.id}</span>
        <span class="muted mono">(${s.point.x.toFixed(2)}, 0, ${s.point.z.toFixed(2)})</span>
        <span class="sc-actions">
          <button data-sel>选中</button>
          <button class="danger" data-del>删除</button>
        </span>
      </div>
      <table class="readings">
        <thead><tr><th>材料段</th><th>长度 L</th><th>段透过率 T</th><th>进 / 出位置</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="mono" style="margin-top:4px">
        总长度 ${totalL.toFixed(3)} · 总透过率 (${tr.totalTransmittance.x.toFixed(3)},
        ${tr.totalTransmittance.y.toFixed(3)}, ${tr.totalTransmittance.z.toFixed(3)})
        · 最终线性色 (${tr.colorLinear.x.toFixed(3)}, ${tr.colorLinear.y.toFixed(3)},
        ${tr.colorLinear.z.toFixed(3)})
      </div>`;
  }
}
