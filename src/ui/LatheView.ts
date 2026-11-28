import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { LatheMeshData, ProfilePoint } from '../core/types';

export interface LatheViewOptions {
  onSelectPoint: (index: number | null) => void;
}

/**
 * three.js 车削视图。网格数据完全来自 core/lathe，这里只负责渲染与交互。
 * 提供：实体/线框切换、单面/双面切换、自动旋转、按剖面点拾取（二维点索引对照）。
 */
export class LatheView {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private mesh: THREE.Mesh | null = null;
  private wire: THREE.LineSegments | null = null;
  private markers: THREE.Mesh[] = [];
  private markerGroup = new THREE.Group();
  private material: THREE.MeshStandardMaterial;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private profile: ProfilePoint[] = [];
  private autoRotate = false;
  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private frame = 0;

  constructor(container: HTMLElement, options: LatheViewOptions) {
    this.container = container;
    const width = container.clientWidth;
    const height = container.clientHeight;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#f4f6fb');

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 100);
    this.camera.position.set(2.4, 1.7, 2.6);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 0.55, 0);

    const hemi = new THREE.HemisphereLight(0xffffff, 0xd8deea, 1.1);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(3, 5, 4);
    const fill = new THREE.DirectionalLight(0xcfe0ff, 0.6);
    fill.position.set(-4, 2, -3);
    this.scene.add(hemi, key, fill);
    this.scene.add(this.markerGroup);

    this.material = new THREE.MeshStandardMaterial({
      color: 0xc97b4a, // 陶土色
      roughness: 0.72,
      metalness: 0.02,
      side: THREE.FrontSide, // 单向表面：背面不渲染，面朝向错误会立刻暴露
      flatShading: false,
    });

    // 旋转轴参考线。
    const axisGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -0.2, 0),
      new THREE.Vector3(0, 1.6, 0),
    ]);
    const axis = new THREE.Line(
      axisGeom,
      new THREE.LineDashedMaterial({ color: 0x5b8def, dashSize: 0.06, gapSize: 0.04 }),
    );
    axis.computeLineDistances();
    this.scene.add(axis);

    this.renderer.domElement.addEventListener('pointerdown', (e) => {
      const picked = this.pick(e);
      options.onSelectPoint(picked);
    });

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.animate();
  }

  /** 用最新网格数据替换场景中的网格（旧几何体完整释放，不残留切面）。 */
  updateMesh(data: LatheMeshData, profile: ProfilePoint[]): void {
    this.profile = profile;
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    if (this.wire) {
      this.scene.remove(this.wire);
      this.wire.geometry.dispose();
      this.wire = null;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normals, 3));
    geometry.setIndex(data.indices);

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.scene.add(this.mesh);

    const wireGeom = new THREE.WireframeGeometry(geometry);
    this.wire = new THREE.LineSegments(
      wireGeom,
      new THREE.LineBasicMaterial({ color: 0x5a3a26, transparent: true, opacity: 0.35 }),
    );
    this.wire.visible = false;
    this.scene.add(this.wire);

    this.rebuildMarkers();
  }

  /** 在每个剖面点车出来的第一圈位置放标记球，球上记录剖面点索引。 */
  private rebuildMarkers(): void {
    this.markerGroup.clear();
    this.markers = [];
    if (this.profile.length === 0) return;
    const radius = 0.035;
    this.profile.forEach((p, i) => {
      const geom = new THREE.SphereGeometry(radius, 14, 10);
      const mat = new THREE.MeshStandardMaterial({
        color: p.sharp ? 0x9b6dff : 0x1f6feb,
        roughness: 0.4,
        emissive: new THREE.Color(0x000000),
      });
      const marker = new THREE.Mesh(geom, mat);
      // θ=0 处的位置，与二维编辑器共用点索引。
      marker.position.set(p.r, p.y, 0);
      marker.userData.profileIndex = i;
      this.markerGroup.add(marker);
      this.markers.push(marker);
    });
  }

  setSelected(index: number | null): void {
    this.markers.forEach((m, i) => {
      const mat = m.material as THREE.MeshStandardMaterial;
      if (i === index) {
        mat.emissive.set(0xff8a00);
        m.scale.setScalar(1.5);
      } else {
        mat.emissive.set(0x000000);
        m.scale.setScalar(1);
      }
    });
  }

  setWireframe(on: boolean): void {
    if (this.wire) this.wire.visible = on;
  }

  setDoubleSided(on: boolean): void {
    this.material.side = on ? THREE.DoubleSide : THREE.FrontSide;
    this.material.needsUpdate = true;
  }

  setAutoRotate(on: boolean): void {
    this.autoRotate = on;
  }

  private pick(event: MouseEvent): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.markers, false);
    if (hits.length === 0) return null;
    const idx = hits[0].object.userData.profileIndex;
    return typeof idx === 'number' ? idx : null;
  }

  private handleResize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private animate = (): void => {
    this.frame = requestAnimationFrame(this.animate);
    if (this.autoRotate && this.mesh) {
      this.mesh.rotation.y += 0.008;
      if (this.wire) this.wire.rotation.y = this.mesh.rotation.y;
      this.markerGroup.rotation.y = this.mesh.rotation.y;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
