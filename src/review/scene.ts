import * as THREE from 'three';
import type { StackPayload } from './protocol';

// 不依赖 three/examples 的 OrbitControls，手写最小轨道控制，减少复盘脚本体积。
class MiniOrbit {
  private theta = Math.PI * 0.25;
  private phi = Math.PI * 0.32;
  private radius: number;
  private target = new THREE.Vector3(0, 1.2, 0);
  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  constructor(private camera: THREE.PerspectiveCamera, el: HTMLElement) {
    this.radius = Math.max(camera.position.length(), 20);
    el.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    this.apply();
  }

  private onDown = (e: PointerEvent): void => {
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };
  private onMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.theta -= (e.clientX - this.lastX) * 0.006;
    this.phi = Math.min(Math.PI * 0.49, Math.max(0.08, this.phi - (e.clientY - this.lastY) * 0.006));
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.apply();
  };
  private onUp = (): void => {
    this.dragging = false;
  };
  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.radius = Math.min(120, Math.max(6, this.radius * (1 + Math.sign(e.deltaY) * 0.08)));
    this.apply();
  };
  private apply(): void {
    const sinPhi = Math.sin(this.phi);
    this.camera.position.set(
      this.target.x + this.radius * sinPhi * Math.cos(this.theta),
      this.target.y + this.radius * Math.cos(this.phi),
      this.target.z + this.radius * sinPhi * Math.sin(this.theta),
    );
    this.camera.lookAt(this.target);
  }
  dispose(el: HTMLElement): void {
    el.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('wheel', this.onWheel);
  }
}

export interface SceneStats {
  visible: number;
  total: number;
  cursorTime: number;
  maxTime: number;
}

const SLOT_PITCH = 2.4;

/**
 * 几万箱用单个 InstancedMesh 渲染（一次 draw call）。
 * 回放通过 instanceCount 增长实现，避免每帧重算矩阵；矩阵在就绪时一次性算好。
 */
export class StackScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private orbit: MiniOrbit;
  private mesh: THREE.InstancedMesh | null = null;
  private payload: StackPayload | null = null;
  private order: Uint32Array | null = null;
  private raf = 0;
  private playing = false;
  private speed = 1;
  private cursor = 0; // 已显示的实例数
  private onStats: (s: SceneStats) => void;
  private lastFrame = 0;

  constructor(container: HTMLElement, onStats: (s: SceneStats) => void) {
    this.onStats = onStats;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(
      50,
      container.clientWidth / container.clientHeight,
      0.1,
      500,
    );
    this.camera.position.set(24, 20, 24);
    this.orbit = new MiniOrbit(this.camera, this.renderer.domElement);

    this.scene.background = new THREE.Color(0x141a26);
    const hemi = new THREE.HemisphereLight(0xdce8ff, 0x2a3140, 1.6);
    const ambient = new THREE.AmbientLight(0xffffff, 0.45);
    const dir = new THREE.DirectionalLight(0xffffff, 1.8);
    dir.position.set(20, 40, 10);
    this.scene.add(hemi, ambient, dir);
  }

  load(payload: StackPayload): void {
    this.disposeMesh();
    this.payload = payload;
    const { count, slots, dims, times, gridW, gridD } = payload;

    // 按入垛时间排序，回放顺序即真实堆放顺序
    const order = Uint32Array.from(
      Array.from({ length: count }, (_, i) => i).sort((a, b) => times[a] - times[b]),
    );
    this.order = order;

    const geo = new THREE.BoxGeometry(1, 1, 1);
    // 注意：instanceColor 走独立的 USE_INSTANCING_COLOR shader 分支，不能开 vertexColors
    // （几何体本身没有 color attribute，开启后 vColor 链路反而异常导致箱体发黑）
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.05 });
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);

    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    const stackHeight = new Map<number, number>();
    const originX = -((gridW - 1) * SLOT_PITCH) / 2;
    const originZ = -((gridD - 1) * SLOT_PITCH) / 2;

    for (let k = 0; k < count; k++) {
      const i = order[k];
      const slot = slots[i];
      const level = stackHeight.get(slot) ?? 0;
      stackHeight.set(slot, level + 1);
      const gx = slot % gridW;
      const gz = Math.floor(slot / gridW);
      const w = dims[i * 3];
      const h = dims[i * 3 + 1];
      const d = dims[i * 3 + 2];
      m.makeScale(w, h, d);
      m.setPosition(
        originX + gx * SLOT_PITCH,
        level * SLOT_PITCH + h / 2,
        originZ + gz * SLOT_PITCH,
      );
      mesh.setMatrixAt(k, m);
      // 高度层着色：底层偏蓝、高层偏暖，一眼看出垛形
      color.setHSL(0.58 - Math.min(0.5, level * 0.05), 0.6, 0.55 + Math.min(0.25, level * 0.03));
      mesh.setColorAt(k, color);
    }
    mesh.count = 0;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.mesh = mesh;
    this.scene.add(mesh);

    // 场地网格
    const grid = new THREE.GridHelper(
      Math.max(gridW, gridD) * SLOT_PITCH + 4,
      Math.max(gridW, gridD) + 2,
      0x3a4660,
      0x222a3a,
    );
    grid.name = 'floor';
    this.scene.add(grid);

    this.cursor = 0;
    this.emitStats();
    this.render();
  }

  play(): void {
    if (!this.payload || this.playing) return;
    this.playing = true;
    this.lastFrame = performance.now();
    const tick = (now: number): void => {
      if (!this.playing || !this.payload || !this.mesh) return;
      const dt = now - this.lastFrame;
      this.lastFrame = now;
      // 基础速率：约 12 秒放完全部箱子，再乘速度档
      const perMs = this.payload.count / 12000;
      this.cursor = Math.min(this.payload.count, this.cursor + perMs * this.speed * dt);
      this.mesh.count = Math.floor(this.cursor);
      this.render();
      this.emitStats();
      if (this.cursor >= this.payload.count) {
        this.playing = false;
        return;
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  pause(): void {
    this.playing = false;
    cancelAnimationFrame(this.raf);
  }

  seek(percent: number): void {
    if (!this.payload || !this.mesh) return;
    this.pause();
    this.cursor = Math.floor((percent / 100) * this.payload.count);
    this.mesh.count = this.cursor;
    this.render();
    this.emitStats();
  }

  setSpeed(s: number): void {
    this.speed = s;
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.render();
  }

  private emitStats(): void {
    if (!this.payload) return;
    const order = this.order!;
    const maxTime = this.payload.times[order[this.payload.count - 1]];
    const idx = Math.min(this.payload.count - 1, Math.max(0, Math.floor(this.cursor) - 1));
    const cursorTime = this.cursor > 0 ? this.payload.times[order[idx]] : 0;
    this.onStats({
      visible: Math.floor(this.cursor),
      total: this.payload.count,
      cursorTime,
      maxTime,
    });
  }

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private disposeMesh(): void {
    this.pause();
    const old = this.mesh;
    if (old) {
      this.scene.remove(old);
      old.geometry.dispose();
      (old.material as THREE.Material).dispose();
      this.mesh = null;
    }
    const floor = this.scene.getObjectByName('floor');
    if (floor) {
      this.scene.remove(floor);
      if (floor instanceof THREE.GridHelper) floor.geometry.dispose();
    }
  }

  /** 切班 / 退出时彻底回收 GPU 资源，旧场景不会在后台继续渲染。 */
  dispose(): void {
    this.disposeMesh();
    this.orbit.dispose(this.renderer.domElement);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
