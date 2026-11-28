import * as THREE from 'three';
import {
  MAX_SLABS,
  traceThroughPoint,
  type SlabConfig,
  type TraceResult,
} from './physics';

export interface Sample {
  id: string;
  /** 底板上的取样点（y=0） */
  point: THREE.Vector3;
  group: THREE.Group;
  trace: TraceResult | null;
  label: HTMLDivElement;
}

/**
 * 取样点管理：每个取样点包含
 * - 底板上的环形标记；
 * - 从眼点到底板的完整观察线（琥珀色）；
 * - 每段材料内的子线段（按样板颜色着色）与进/出八面体标记；
 * - 屏幕空间 HTML 标签。
 * 每帧从当前相机位置重新追踪，旋转镜头/样板时读数与画面同步。
 */
export class SampleManager {
  readonly root = new THREE.Group();
  private readonly samples: Sample[] = [];
  private readonly slabColorById = new Map<string, THREE.Color>();
  private readonly labelsRoot: HTMLElement;
  private readonly camera: THREE.PerspectiveCamera;
  private slabRuntimes: SlabConfig[] = [];
  private seq = 0;
  selectedId: string | null = null;
  onSelectionChange: ((id: string | null) => void) | null = null;

  constructor(camera: THREE.PerspectiveCamera, labelsRoot: HTMLElement) {
    this.camera = camera;
    this.labelsRoot = labelsRoot;
    this.root.name = 'samples';
  }

  setSlabs(slabs: SlabConfig[]): void {
    this.slabRuntimes = slabs;
    this.slabColorById.clear();
    for (const s of slabs) {
      this.slabColorById.set(s.id, new THREE.Color(s.color));
    }
  }

  get list(): readonly Sample[] {
    return this.samples;
  }

  get selected(): Sample | null {
    return this.samples.find((s) => s.id === this.selectedId) ?? null;
  }

  add(point: THREE.Vector3): Sample {
    const id = `S${++this.seq}`;
    const group = new THREE.Group();
    group.name = `sample-${id}`;

    // 底板标记：圆环 + 中心小球
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.09, 0.13, 32),
      new THREE.MeshBasicMaterial({
        color: 0xffc24d,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(point.x, 0.012, point.z);
    ring.renderOrder = 50;

    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffc24d, depthTest: false }),
    );
    dot.position.set(point.x, 0.02, point.z);
    dot.renderOrder = 51;
    group.add(ring, dot);

    // 完整观察线
    const rayGeometry = new THREE.BufferGeometry();
    rayGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(6), 3),
    );
    const rayLine = new THREE.Line(
      rayGeometry,
      new THREE.LineBasicMaterial({
        color: 0xffc24d,
        transparent: true,
        opacity: 0.55,
        depthTest: false,
      }),
    );
    rayLine.renderOrder = 48;
    group.add(rayLine);

    // 材料内分段（每段两个顶点 + 顶点色）
    const segGeometry = new THREE.BufferGeometry();
    const maxSegs = MAX_SLABS;
    segGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(maxSegs * 6), 3),
    );
    segGeometry.setAttribute(
      'color',
      new THREE.BufferAttribute(new Float32Array(maxSegs * 6), 3),
    );
    segGeometry.setDrawRange(0, 0);
    const segLines = new THREE.LineSegments(
      segGeometry,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        depthTest: false,
      }),
    );
    segLines.renderOrder = 49;
    group.add(segLines);

    // 进出点八面体
    const endpoints = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.055, 0),
      new THREE.MeshBasicMaterial({ depthTest: false }),
      maxSegs * 2,
    );
    endpoints.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    endpoints.setColorAt(0, new THREE.Color(1, 1, 1));
    endpoints.count = 0;
    endpoints.renderOrder = 52;
    group.add(endpoints);

    const label = document.createElement('div');
    label.className = 'sample-label';
    label.textContent = id;
    this.labelsRoot.appendChild(label);

    const sample: Sample = {
      id,
      point: point.clone(),
      group,
      trace: null,
      label,
    };
    group.userData.sampleId = id;
    this.root.add(group);
    this.samples.push(sample);
    this.refresh();
    return sample;
  }

  select(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    for (const s of this.samples) {
      const active = s.id === id;
      s.label.classList.toggle('selected', active);
      const ring = s.group.children[0] as THREE.Mesh;
      (ring.material as THREE.MeshBasicMaterial).color.set(
        active ? 0x5aa9ff : 0xffc24d,
      );
    }
    this.onSelectionChange?.(id);
  }

  remove(id: string): void {
    const idx = this.samples.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const [sample] = this.samples.splice(idx, 1);
    this.root.remove(sample.group);
    sample.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.InstancedMesh) {
        o.geometry.dispose();
        const m = o.material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m.dispose();
      }
    });
    sample.label.remove();
    if (this.selectedId === id) this.select(null);
  }

  clear(): void {
    for (const s of [...this.samples]) this.remove(s.id);
    this.seq = 0;
  }

  /** 每帧：重新追踪所有取样点并刷新可视化 */
  refresh(): void {
    const width = this.labelsRoot.clientWidth;
    const height = this.labelsRoot.clientHeight;
    const m = new THREE.Matrix4();

    for (const sample of this.samples) {
      const trace = traceThroughPoint(this.camera, sample.point, this.slabRuntimes);
      sample.trace = trace;

      const group = sample.group;
      const rayLine = group.children[2] as THREE.Line;
      const segLines = group.children[3] as THREE.LineSegments;
      const endpoints = group.children[4] as THREE.InstancedMesh;

      // 观察线终点：优先底板交点，否则取最后一个出口
      const endPoint =
        trace.floorHit ??
        (trace.segments.length
          ? trace.segments[trace.segments.length - 1].exit
          : sample.point);
      const eye = new THREE.Vector3();
      this.camera.getWorldPosition(eye);
      const rp = rayLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      rp.setXYZ(0, eye.x, eye.y, eye.z);
      rp.setXYZ(1, endPoint.x, endPoint.y, endPoint.z);
      rp.needsUpdate = true;

      // 材料内分段
      const sp = segLines.geometry.getAttribute('position') as THREE.BufferAttribute;
      const sc = segLines.geometry.getAttribute('color') as THREE.BufferAttribute;
      let vi = 0;
      for (const seg of trace.segments) {
        const color = this.slabColorById.get(seg.slabId) ?? new THREE.Color(1, 0, 1);
        sp.setXYZ(vi, seg.enter.x, seg.enter.y, seg.enter.z);
        sc.setXYZ(vi, color.r, color.g, color.b);
        vi++;
        sp.setXYZ(vi, seg.exit.x, seg.exit.y, seg.exit.z);
        sc.setXYZ(vi, color.r, color.g, color.b);
        vi++;
      }
      sp.needsUpdate = true;
      sc.needsUpdate = true;
      segLines.geometry.setDrawRange(0, vi);
      segLines.geometry.computeBoundingSphere();

      // 进出点
      const q = new THREE.Quaternion();
      const s = new THREE.Vector3(1, 1, 1);
      let ii = 0;
      for (const seg of trace.segments) {
        const color = this.slabColorById.get(seg.slabId) ?? new THREE.Color(1, 0, 1);
        m.compose(seg.enter, q, s);
        endpoints.setMatrixAt(ii, m);
        endpoints.setColorAt(ii, color);
        ii++;
        m.compose(seg.exit, q, s);
        endpoints.setMatrixAt(ii, m);
        endpoints.setColorAt(ii, color);
        ii++;
      }
      endpoints.count = ii;
      endpoints.instanceMatrix.needsUpdate = true;
      if (endpoints.instanceColor) endpoints.instanceColor.needsUpdate = true;

      // HTML 标签：保持精简避免相邻标签重叠；透过率详情见侧栏
      const totalL = trace.segments.reduce((acc, x) => acc + x.length, 0);
      sample.label.textContent =
        `${sample.id} · L=${totalL.toFixed(2)}` +
        (trace.missesAllSlabs ? ' · 空' : '');
      const projected = sample.point.clone().project(this.camera);
      const sx = (projected.x * 0.5 + 0.5) * width;
      const sy = (-projected.y * 0.5 + 0.5) * height;
      sample.label.style.left = `${sx}px`;
      sample.label.style.top = `${sy - 14}px`;
      sample.label.style.display =
        projected.z < 1 && projected.z > -1 ? 'block' : 'none';
    }
  }
}
