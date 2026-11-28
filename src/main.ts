import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { WaterField } from './water';
import { traceCaustics, type TraceOutput } from './tracer';

// ---------------------------------------------------------------- 常量

const TRAY_W = 2; // 盘 x 向宽度
const TRAY_H = 2; // 盘 z 向宽度
const FIXED_SAMPLE_TIME = 2.4;

// ---------------------------------------------------------------- 状态

const state = {
  playing: true,
  time: 0,
  depth: 0.6,
  amplitude: 0.025,
  azimuth: 35,    // 度
  elevation: 60,  // 度,90 = 正上方
  raysPerSide: 128,
  gain: 1,        // 只影响显示
  range: 6,       // 色标上限(相对照度)
  view: '3d' as '3d' | 'top' | 'side',
  selectedSample: -1,
};

const field = new WaterField();
let trace: TraceOutput | null = null;
let dirty = true; // 需要重新追迹

function lightDir(): THREE.Vector3 {
  const az = (state.azimuth * Math.PI) / 180;
  const el = (state.elevation * Math.PI) / 180;
  return new THREE.Vector3(
    Math.cos(el) * Math.sin(az),
    -Math.sin(el),
    Math.cos(el) * Math.cos(az),
  ).normalize();
}

// ---------------------------------------------------------------- DOM

function el<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} not found`);
  return e as T;
}

const viewport = el<HTMLDivElement>('viewport');
const ui = {
  btnPlay: el<HTMLButtonElement>('btnPlay'),
  btnStep: el<HTMLButtonElement>('btnStep'),
  timeSlider: el<HTMLInputElement>('timeSlider'),
  timeLabel: el<HTMLSpanElement>('timeLabel'),
  depth: el<HTMLInputElement>('depth'),
  depthLabel: el<HTMLSpanElement>('depthLabel'),
  amp: el<HTMLInputElement>('amp'),
  ampLabel: el<HTMLSpanElement>('ampLabel'),
  az: el<HTMLInputElement>('az'),
  azLabel: el<HTMLSpanElement>('azLabel'),
  el: el<HTMLInputElement>('el'),
  elLabel: el<HTMLSpanElement>('elLabel'),
  rays: el<HTMLSelectElement>('rays'),
  gain: el<HTMLInputElement>('gain'),
  gainLabel: el<HTMLSpanElement>('gainLabel'),
  range: el<HTMLInputElement>('range'),
  rangeLabel: el<HTMLSpanElement>('rangeLabel'),
  maxE: el<HTMLElement>('maxE'),
  meanE: el<HTMLElement>('meanE'),
  outCount: el<HTMLElement>('outCount'),
  hoverE: el<HTMLElement>('hoverE'),
  colorbar: el<HTMLCanvasElement>('colorbar'),
  sampleList: el<HTMLDivElement>('sampleList'),
};

// ---------------------------------------------------------------- three.js 场景

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101418);

scene.add(new THREE.AmbientLight(0xffffff, 0.5));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(2, 3, 1);
scene.add(sun);

// 相机:三维 / 俯视 / 侧视
const perspCam = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
perspCam.position.set(2.4, 1.8, 2.4);
perspCam.lookAt(0, -0.3, 0);

const topCam = new THREE.OrthographicCamera(-1.15, 1.15, 1.15, -1.15, 0.01, 20);
topCam.position.set(0, 3, 0);
topCam.up.set(0, 0, -1);
topCam.lookAt(0, 0, 0);

const sideCam = new THREE.OrthographicCamera(-1.3, 1.3, 0.75, -1.35, 0.01, 20);
sideCam.position.set(0, -0.2, 3.2);
sideCam.lookAt(0, -0.2, 0);

const controls = new OrbitControls(perspCam, renderer.domElement);
controls.target.set(0, -0.3, 0);

function activeCamera(): THREE.Camera {
  if (state.view === 'top') return topCam;
  if (state.view === 'side') return sideCam;
  return perspCam;
}

// 水面网格
const waterGeo = new THREE.PlaneGeometry(TRAY_W, TRAY_H, 120, 120);
waterGeo.rotateX(-Math.PI / 2);
const waterMesh = new THREE.Mesh(
  waterGeo,
  new THREE.MeshPhongMaterial({
    color: 0x3a7ca8,
    transparent: true,
    opacity: 0.38,
    shininess: 120,
    specular: 0x99ccff,
    side: THREE.DoubleSide,
    depthWrite: false,
  }),
);
scene.add(waterMesh);

// 底面:光纹画布(网格刻度直接画进画布,保证刻度与光纹对齐)
const causticCanvas = document.createElement('canvas');
causticCanvas.width = 512;
causticCanvas.height = 512;
const causticCtx = causticCanvas.getContext('2d')!;
const causticOff = document.createElement('canvas');
const causticOffCtx = causticOff.getContext('2d')!;
let causticImg: ImageData | null = null;
const causticTex = new THREE.CanvasTexture(causticCanvas);
causticTex.colorSpace = THREE.SRGBColorSpace;

const bottomMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(TRAY_W, TRAY_H).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ map: causticTex }),
);
scene.add(bottomMesh);

// 盘壁(线框)
let trayWalls: THREE.LineSegments | null = null;
function rebuildWalls() {
  if (trayWalls) {
    scene.remove(trayWalls);
    trayWalls.geometry.dispose();
  }
  const g = new THREE.BoxGeometry(TRAY_W, state.depth, TRAY_H);
  trayWalls = new THREE.LineSegments(
    new THREE.EdgesGeometry(g),
    new THREE.LineBasicMaterial({ color: 0x4a5a6a }),
  );
  trayWalls.position.y = -state.depth / 2;
  scene.add(trayWalls);
  g.dispose();
}

// 光线(可视化子集):盘内青色 / 出界红色
const MAX_VIZ = 700;
function makeRayLines(color: number) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_VIZ * 2 * 3), 3));
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45 });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  scene.add(lines);
  return lines;
}
const rayLinesIn = makeRayLines(0x39c6ff);
const rayLinesOut = makeRayLines(0xff5555);

// 样例光线:黄色,选中变品红
const sampleLines = new THREE.LineSegments(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({ color: 0xffd94a }),
);
sampleLines.frustumCulled = false;
scene.add(sampleLines);
const selectedLine = new THREE.Line(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({ color: 0xff4ad9 }),
);
selectedLine.frustumCulled = false;
scene.add(selectedLine);

// 入射点 / 落点标记
function makePoints(color: number, size: number) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3));
  const pts = new THREE.Points(
    geo,
    new THREE.PointsMaterial({ color, size, sizeAttenuation: false }),
  );
  pts.frustumCulled = false;
  scene.add(pts);
  return pts;
}
const entryPoints = makePoints(0xffffff, 6);
const hitPoints = makePoints(0xffd94a, 6);

// 灯光箭头 + 可拖动光柄
const lightArrow = new THREE.ArrowHelper(
  lightDir(), lightDir().multiplyScalar(-1.6), 1.3, 0xffcc33, 0.18, 0.1,
);
scene.add(lightArrow);
const lightHandle = new THREE.Mesh(
  new THREE.SphereGeometry(0.06, 16, 16),
  new THREE.MeshBasicMaterial({ color: 0xffcc33 }),
);
scene.add(lightHandle);

function updateLightGizmo() {
  const d = lightDir();
  lightArrow.position.copy(d).multiplyScalar(-1.6);
  lightArrow.setDirection(d);
  lightHandle.position.copy(d).multiplyScalar(-1.75);
}

// ---------------------------------------------------------------- 色标与底面纹理

/** 黑 → 深蓝 → 青 → 黄 → 白 */
function colormap(v: number): [number, number, number] {
  const stops: [number, [number, number, number]][] = [
    [0.0, [8, 8, 24]],
    [0.3, [16, 60, 160]],
    [0.55, [20, 180, 210]],
    [0.8, [255, 220, 70]],
    [1.0, [255, 255, 255]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [v0, c0] = stops[i - 1];
      const [v1, c1] = stops[i];
      const f = (v - v0) / (v1 - v0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return [255, 255, 255];
}

function redrawBottom() {
  if (!trace) return;
  const { hist, res } = trace;
  if (!causticImg || causticOff.width !== res) {
    causticOff.width = res;
    causticOff.height = res;
    causticImg = causticOffCtx.createImageData(res, res);
  }
  const data = causticImg.data;
  const invRange = state.gain / state.range; // 增益只作用于显示
  for (let i = 0; i < hist.length; i++) {
    const v = Math.min(1, hist[i] * invRange);
    const [r, g, b] = colormap(v);
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  causticOffCtx.putImageData(causticImg, 0, 0);

  const ctx = causticCtx;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(causticOff, 0, 0, 512, 512);

  // 刻度网格:每 0.1 单位细线,每 0.5 单位粗线 + 数字
  const px = (u: number) => ((u + TRAY_W / 2) / TRAY_W) * 512;
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 1;
  for (let u = -1; u <= 1.001; u += 0.1) {
    ctx.beginPath(); ctx.moveTo(px(u), 0); ctx.lineTo(px(u), 512); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, px(u)); ctx.lineTo(512, px(u)); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.font = '11px Menlo, monospace';
  for (let u = -1; u <= 1.001; u += 0.5) {
    ctx.beginPath(); ctx.moveTo(px(u), 0); ctx.lineTo(px(u), 512); ctx.stroke();
    ctx.beginPath();ctx.moveTo(0, px(u)); ctx.lineTo(512, px(u)); ctx.stroke();
    ctx.fillText(u.toFixed(1), px(u) + 3, 12);
    ctx.fillText(u.toFixed(1), 3, px(u) - 3);
  }
  causticTex.needsUpdate = true;
}

function redrawColorbar() {
  const ctx = ui.colorbar.getContext('2d')!;
  const w = ui.colorbar.width;
  const h = ui.colorbar.height;
  for (let x = 0; x < w; x++) {
    const [r, g, b] = colormap(x / (w - 1));
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(x, 0, 1, h - 10);
  }
  ctx.fillStyle = '#cfd8e3';
  ctx.font = '9px Menlo, monospace';
  ctx.textAlign = 'center';
  // 刻度显示真实照度值:显示值 = 照度 × 增益,色标上限对应 range
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const e = (f * state.range) / state.gain;
    ctx.fillText(e.toPrecision(2), 4 + f * (w - 8), h - 1);
  }
  ctx.textAlign = 'left';
}

// ---------------------------------------------------------------- 更新

function updateWaterMesh() {
  const pos = waterGeo.attributes.position as THREE.BufferAttribute;
  const t = state.time;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, field.height(pos.getX(i), pos.getZ(i), t));
  }
  pos.needsUpdate = true;
  waterGeo.computeVertexNormals();
}

function updateRayLines() {
  if (!trace) return;
  const fill = (lines: THREE.LineSegments, rays: { a: THREE.Vector3; b: THREE.Vector3 }[]) => {
    const attr = lines.geometry.attributes.position as THREE.BufferAttribute;
    const n = Math.min(rays.length, MAX_VIZ);
    for (let i = 0; i < n; i++) {
      attr.setXYZ(i * 2, rays[i].a.x, rays[i].a.y, rays[i].a.z);
      attr.setXYZ(i * 2 + 1, rays[i].b.x, rays[i].b.y, rays[i].b.z);
    }
    lines.geometry.setDrawRange(0, n * 2);
    attr.needsUpdate = true;
  };
  fill(rayLinesIn, trace.vizRays.filter((r) => !r.out));
  fill(rayLinesOut, trace.vizRays.filter((r) => r.out));

  // 样例光线
  const sPos = new Float32Array(trace.sampleRays.length * 2 * 3);
  trace.sampleRays.forEach((r, i) => {
    sPos.set([r.entry.x, r.entry.y, r.entry.z, r.end.x, r.end.y, r.end.z], i * 6);
  });
  sampleLines.geometry.setAttribute('position', new THREE.BufferAttribute(sPos, 3));

  // 入射点 / 落点标记
  const eAttr = entryPoints.geometry.attributes.position as THREE.BufferAttribute;
  const hAttr = hitPoints.geometry.attributes.position as THREE.BufferAttribute;
  trace.sampleRays.forEach((r, i) => {
    eAttr.setXYZ(i, r.entry.x, r.entry.y, r.entry.z);
    const h = r.bottomHit ?? r.end;
    hAttr.setXYZ(i, h.x, h.y, h.z);
  });
  eAttr.needsUpdate = true;
  hAttr.needsUpdate = true;

  // 选中的样例光线
  if (state.selectedSample >= 0 && trace.sampleRays[state.selectedSample]) {
    const r = trace.sampleRays[state.selectedSample];
    selectedLine.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array([r.entry.x, r.entry.y, r.entry.z, r.end.x, r.end.y, r.end.z]), 3,
      ),
    );
    selectedLine.visible = true;
  } else {
    selectedLine.visible = false;
  }
}

const sampleRows: HTMLDivElement[] = [];
function buildSampleList() {
  ui.sampleList.innerHTML = '';
  sampleRows.length = 0;
  for (let i = 0; i < 8; i++) {
    const row = document.createElement('div');
    row.className = 'sample-row';
    row.addEventListener('click', () => {
      state.selectedSample = state.selectedSample === i ? -1 : i;
      sampleRows.forEach((r, j) => r.classList.toggle('selected', j === state.selectedSample));
      updateRayLines();
    });
    ui.sampleList.appendChild(row);
    sampleRows.push(row);
  }
}

function updateSampleList() {
  if (!trace) return;
  trace.sampleRays.forEach((r, i) => {
    const e = `入射(${r.entry.x.toFixed(2)}, ${r.entry.z.toFixed(2)})`;
    if (r.bottomHit) {
      sampleRows[i].innerHTML =
        `#${i + 1} ${e} → 底(${r.bottomHit.x.toFixed(2)}, ${r.bottomHit.z.toFixed(2)})`;
    } else {
      sampleRows[i].innerHTML =
        `#${i + 1} ${e} → <span class="out">出界(${r.end.x.toFixed(2)}, ${r.end.z.toFixed(2)})</span>`;
    }
  });
}

function updateStats() {
  if (!trace) return;
  ui.maxE.textContent = trace.maxE.toFixed(2);
  ui.meanE.textContent = trace.meanE.toFixed(3);
  ui.outCount.textContent = `${trace.outCount} / ${trace.totalRays}`;
}

function recompute() {
  field.amplitude = state.amplitude;
  trace = traceCaustics(field, {
    time: state.time,
    lightDir: lightDir(),
    depth: state.depth,
    width: TRAY_W,
    height: TRAY_H,
    raysPerSide: state.raysPerSide,
  });
  updateWaterMesh();
  updateRayLines();
  updateSampleList();
  updateStats();
  redrawBottom();
}

function updateLabels() {
  ui.timeLabel.textContent = `t = ${state.time.toFixed(3)} s`;
  if (document.activeElement !== ui.timeSlider) ui.timeSlider.value = String(state.time);
  ui.depthLabel.textContent = `${state.depth.toFixed(2)}`;
  ui.ampLabel.textContent = `${state.amplitude.toFixed(3)}`;
  ui.azLabel.textContent = `${state.azimuth.toFixed(0)}°`;
  ui.elLabel.textContent = `${state.elevation.toFixed(1)}°`;
  ui.gainLabel.textContent = `×${state.gain.toFixed(2)}`;
  ui.rangeLabel.textContent = `${state.range.toFixed(1)}`;
}

// ---------------------------------------------------------------- 事件绑定

ui.btnPlay.addEventListener('click', () => {
  state.playing = !state.playing;
  ui.btnPlay.textContent = state.playing ? '暂停' : '继续';
});
ui.btnStep.addEventListener('click', () => {
  state.playing = false;
  ui.btnPlay.textContent = '继续';
  state.time = Math.min(20, state.time + 1 / 60);
  dirty = true;
});
ui.timeSlider.addEventListener('input', () => {
  state.time = parseFloat(ui.timeSlider.value);
  dirty = true;
});
ui.depth.addEventListener('input', () => {
  state.depth = parseFloat(ui.depth.value);
  bottomMesh.position.y = -state.depth + 0.002;
  rebuildWalls();
  dirty = true;
});
ui.amp.addEventListener('input', () => {
  state.amplitude = parseFloat(ui.amp.value);
  dirty = true;
});
ui.az.addEventListener('input', () => {
  state.azimuth = parseFloat(ui.az.value);
  updateLightGizmo();
  dirty = true;
});
ui.el.addEventListener('input', () => {
  state.elevation = parseFloat(ui.el.value);
  updateLightGizmo();
  dirty = true;
});
ui.rays.addEventListener('change', () => {
  state.raysPerSide = parseInt(ui.rays.value, 10);
  dirty = true;
});
ui.gain.addEventListener('input', () => {
  state.gain = Math.pow(10, parseFloat(ui.gain.value));
  redrawBottom(); // 只重画显示,不重新追迹
  redrawColorbar();
});
ui.range.addEventListener('input', () => {
  state.range = parseFloat(ui.range.value);
  redrawBottom();
  redrawColorbar();
});

// 视角切换
const viewButtons: [string, typeof state.view][] = [
  ['view3d', '3d'], ['viewTop', 'top'], ['viewSide', 'side'],
];
for (const [id, v] of viewButtons) {
  el<HTMLButtonElement>(id).addEventListener('click', () => {
    state.view = v;
    controls.enabled = v === '3d';
    for (const [id2] of viewButtons) el<HTMLButtonElement>(id2).classList.toggle('active', id2 === id);
  });
}

// 预设
function applyPreset(p: Partial<typeof state>) {
  Object.assign(state, p);
  ui.depth.value = String(state.depth);
  ui.amp.value = String(state.amplitude);
  ui.az.value = String(state.azimuth);
  ui.el.value = String(state.elevation);
  ui.timeSlider.value = String(state.time);
  ui.btnPlay.textContent = state.playing ? '暂停' : '继续';
  bottomMesh.position.y = -state.depth + 0.002;
  rebuildWalls();
  updateLightGizmo();
  dirty = true;
}
el<HTMLButtonElement>('presetFlat').addEventListener('click', () =>
  applyPreset({ amplitude: 0, elevation: 90, azimuth: 0, depth: 0.6 }));
el<HTMLButtonElement>('presetOblique').addEventListener('click', () =>
  applyPreset({ amplitude: 0, elevation: 45, azimuth: 35, depth: 0.6 }));
el<HTMLButtonElement>('presetFocus').addEventListener('click', () =>
  applyPreset({ amplitude: 0.025, elevation: 90, azimuth: 0, depth: 0.8 }));
el<HTMLButtonElement>('presetFixed').addEventListener('click', () =>
  applyPreset({ amplitude: 0.025, elevation: 90, azimuth: 0, depth: 0.6, time: FIXED_SAMPLE_TIME, playing: false }));

// 光柄拖动
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let draggingLight = false;

function setPointer(e: PointerEvent) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  setPointer(e);
  raycaster.setFromCamera(pointer, activeCamera());
  if (raycaster.intersectObject(lightHandle).length > 0) {
    draggingLight = true;
    controls.enabled = false;
    renderer.domElement.setPointerCapture(e.pointerId);
  }
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (draggingLight) {
    state.azimuth = (state.azimuth + e.movementX * 0.3 + 360) % 360;
    state.elevation = THREE.MathUtils.clamp(state.elevation - e.movementY * 0.3, 10, 90);
    ui.az.value = String(state.azimuth);
    ui.el.value = String(state.elevation);
    updateLightGizmo();
    dirty = true;
    return;
  }
  // 指针处照度读数
  setPointer(e);
  raycaster.setFromCamera(pointer, activeCamera());
  const ray = raycaster.ray;
  if (Math.abs(ray.direction.y) > 1e-6) {
    const s = (-state.depth - ray.origin.y) / ray.direction.y;
    if (s > 0) {
      const px = ray.origin.x + ray.direction.x * s;
      const pz = ray.origin.z + ray.direction.z * s;
      if (Math.abs(px) <= TRAY_W / 2 && Math.abs(pz) <= TRAY_H / 2 && trace) {
        const cx = Math.floor(((px + TRAY_W / 2) / TRAY_W) * trace.res);
        const cz = Math.floor(((pz + TRAY_H / 2) / TRAY_H) * trace.res);
        ui.hoverE.textContent = trace.hist[cz * trace.res + cx].toFixed(2);
        return;
      }
    }
  }
  ui.hoverE.textContent = '—';
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (draggingLight) {
    draggingLight = false;
    controls.enabled = state.view === '3d';
    renderer.domElement.releasePointerCapture(e.pointerId);
  }
});

// ---------------------------------------------------------------- 主循环

function onResize() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  renderer.setSize(w, h);
  perspCam.aspect = w / h;
  perspCam.updateProjectionMatrix();
  const halfH = 1.18;
  const halfW = (halfH * w) / h;
  topCam.left = -halfW; topCam.right = halfW;
  topCam.top = halfH; topCam.bottom = -halfH;
  topCam.updateProjectionMatrix();
  sideCam.left = -halfW; sideCam.right = halfW;
  sideCam.updateProjectionMatrix();
}
window.addEventListener('resize', onResize);

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  if (state.playing) {
    state.time += dt;
    if (state.time > 20) state.time -= 20; // 循环
    dirty = true;
  }
  if (dirty) {
    dirty = false;
    recompute();
  }
  updateLabels();
  controls.update();
  renderer.render(scene, activeCamera());
}

// ---------------------------------------------------------------- 初始化

bottomMesh.position.y = -state.depth + 0.002;
buildSampleList();
rebuildWalls();
updateLightGizmo();
redrawColorbar();
onResize();
animate();
