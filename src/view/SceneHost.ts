/**
 * three.js scene host. All three.js imports live here (and in no core module).
 *
 * Responsibilities and the reasons they are explicit:
 *  - Framing is computed from the model's own bounds (profile in XY, 0..height
 *    in Z), never from scene objects. Helpers such as the section plane are
 *    much larger than the box and would otherwise hijack the camera.
 *  - Wireframe mode has three independent line sets:
 *      allWire      : every triangle edge, dim            (flat facet wireframe)
 *      chamferWire  : edges of the chamfer bands, bright   (the "bright line")
 *      hardEdgeWire : original un-chamfered box edges, red (painted edge)
 *    The mode exists to compare a bright line lying on the chamfer against
 *    painting the original hard edge, so the two are separate and switchable.
 *  - The section cut is a hand-built quad spanning the box at an edge midpoint,
 *    not a rotated PlaneGeometry, so its orientation is unambiguous.
 *  - frameCorner() puts the camera on the corner bisector close enough that lid
 *    face, chamfer band and wall are all readable at once.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BuiltModel, SmoothingSettings, Vec2, Vec3 } from '../types';
import { PART } from '../types';
import { buildRenderMesh, type RenderMesh } from '../core/smoothing';

export type ViewMode = 'lit' | 'wire';

export interface LightState {
  /** Direction from the model towards the light, world-space degrees. */
  azimuthDeg: number;
  elevationDeg: number;
  intensity: number;
}

export interface SceneStats {
  litVisible: boolean;
  wireVisible: boolean;
  litTriangles: number;
  allWireSegments: number;
  chamferWireSegments: number;
  chamferWireVisible: boolean;
  hardEdgeSegments: number;
  hardEdgeVisible: boolean;
  camera: [number, number, number];
  target: [number, number, number];
}

const FACE_COLORS: Record<number, number> = {
  [PART.upperCap]: 0x8fb7c4,
  [PART.lowerCap]: 0x7fa9b8,
  [PART.upperChamfer]: 0xe6b85e,
  [PART.lowerChamfer]: 0xcf9d47,
  [PART.wall]: 0x567f8f,
};

/** Dim facet wire colour per part. */
const PART_WIRE: Record<number, number> = {
  [PART.upperCap]: 0x4f717d,
  [PART.lowerCap]: 0x456873,
  [PART.upperChamfer]: 0x8d7440,
  [PART.lowerChamfer]: 0x7d6739,
  [PART.wall]: 0x3f606c,
};

export class SceneHost {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;

  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private frame = 0;

  private litGroup = new THREE.Group();
  private wireGroup = new THREE.Group();
  private allWire: THREE.LineSegments | null = null;
  private chamferWire: THREE.LineSegments | null = null;
  private hardEdgeWire: THREE.LineSegments | null = null;
  private highlightGroup = new THREE.Group();
  private sectionGroup = new THREE.Group();
  private lightGizmo = new THREE.Group();

  private hemi: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private modelRoot = new THREE.Group();
  private modelCentre = new THREE.Vector3();
  /** Half the XY extent: used for helper sizes. */
  private modelRadius = 1;
  /** Radius of the bounding sphere around the whole box, for camera distance. */
  private frameRadius = 1;

  private mode: ViewMode = 'lit';
  private showHardEdges = false;
  private showChamferWire = true;
  private smoothing: SmoothingSettings = {
    enabled: true,
    angleDeg: 35,
    lidChamfer: true,
    chamferWall: true,
    wallLid: false,
    averageCapCentre: false,
  };
  private model: BuiltModel | null = null;
  private renderMesh: RenderMesh | null = null;
  private light: LightState = { azimuthDeg: 35, elevationDeg: 55, intensity: 1 };
  private selectedEdge: number | null = null;
  private edgeHighlight: number | null = null;
  private selectedEnd: 'upper' | 'lower' | 'both' = 'both';
  private showSection = true;

  constructor(options: { container: HTMLElement }) {
    this.container = options.container;
    const w = Math.max(this.container.clientWidth, 2);
    const h = Math.max(this.container.clientHeight, 2);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x10161b);

    this.camera = new THREE.PerspectiveCamera(40, w / h, 0.5, 3000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(160, -170, 120);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 1500;

    this.hemi = new THREE.HemisphereLight(0xdfefff, 0x1a262d, 0.5);
    this.scene.add(this.hemi);
    this.keyLight = new THREE.DirectionalLight(0xffffff, 1);
    this.scene.add(this.keyLight, this.keyLight.target);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.2));

    const grid = new THREE.GridHelper(600, 30, 0x24313a, 0x18232a);
    grid.rotation.x = Math.PI / 2;
    this.scene.add(grid);

    this.modelRoot.add(this.litGroup, this.wireGroup, this.highlightGroup, this.sectionGroup, this.lightGizmo);
    this.scene.add(this.modelRoot);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.updateLight();
    this.animate();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private resize(): void {
    const w = Math.max(this.container.clientWidth, 2);
    const h = Math.max(this.container.clientHeight, 2);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private animate = (): void => {
    this.frame = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  // ------------------------------------------------------------------ model

  setModel(model: BuiltModel, keepCamera = false): void {
    this.model = model;
    const pts = model.profile.points;
    const minX = Math.min(...pts.map((p) => p[0]));
    const maxX = Math.max(...pts.map((p) => p[0]));
    const minY = Math.min(...pts.map((p) => p[1]));
    const maxY = Math.max(...pts.map((p) => p[1]));
    this.modelCentre.set((minX + maxX) / 2, (minY + maxY) / 2, model.height / 2);
    this.modelRadius = Math.max(maxX - minX, maxY - minY, model.height, 1) / 2;
    this.frameRadius =
      0.5 * Math.hypot(maxX - minX, maxY - minY, model.height) || this.modelRadius;
    this.applyRenderMesh();
    this.applyHelpers();
    this.updateLight();
    this.controls.minDistance = this.modelRadius * 0.02;
    this.controls.maxDistance = this.modelRadius * 30;
    if (!keepCamera) this.frameModel();
  }

  getModel(): BuiltModel | null {
    return this.model;
  }

  getProbes(): RenderMesh['probes'] | null {
    return this.renderMesh?.probes ?? null;
  }

  setSmoothing(settings: SmoothingSettings): void {
    this.smoothing = { ...settings };
    if (this.model) {
      this.applyRenderMesh();
      this.applyHelpers();
    }
  }

  getSmoothing(): SmoothingSettings {
    return { ...this.smoothing };
  }

  // --------------------------------------------------------------- lighting

  setLight(state: LightState): void {
    this.light = { ...state };
    this.updateLight();
  }

  getLight(): LightState {
    return { ...this.light };
  }

  private lightDirection(): THREE.Vector3 {
    const az = (this.light.azimuthDeg * Math.PI) / 180;
    const el = (this.light.elevationDeg * Math.PI) / 180;
    return new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el));
  }

  private updateLight(): void {
    const dir = this.lightDirection();
    this.keyLight.intensity = this.light.intensity;
    this.keyLight.position.copy(this.modelCentre).add(dir.clone().multiplyScalar(this.modelRadius * 3));
    this.keyLight.target.position.copy(this.modelCentre);
    this.keyLight.target.updateMatrixWorld();
    this.updateLightGizmo(dir);
  }

  private updateLightGizmo(dir: THREE.Vector3): void {
    this.clearGroup(this.lightGizmo);
    const anchor = this.modelCentre.clone().add(dir.clone().multiplyScalar(this.modelRadius * 1.6));
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(this.modelRadius * 0.02, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xffe6a3, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    dot.position.copy(anchor);
    dot.renderOrder = 4;
    this.lightGizmo.add(dot);
    const geo = new THREE.BufferGeometry().setFromPoints([this.modelCentre.clone(), anchor.clone()]);
    this.lightGizmo.add(
      new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x8a7b52, transparent: true, opacity: 0.6 })),
    );
  }

  // ----------------------------------------------------------------- camera

  /** Distance that fits `frameRadius` in the vertical field of view. */
  private fitDistance(margin = 1.12): number {
    const fov = (this.camera.fov * Math.PI) / 180;
    const vDist = this.frameRadius / Math.sin(fov / 2);
    const hFov = 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect);
    const hDist = this.frameRadius / Math.sin(hFov / 2);
    return Math.max(vDist, hDist) * margin;
  }

  frameModel(): void {
    if (!this.model) return;
    this.controls.target.copy(this.modelCentre);
    const dir = new THREE.Vector3(0.72, -0.66, 0.42).normalize();
    this.camera.position.copy(this.modelCentre).add(dir.multiplyScalar(this.fitDistance()));
    this.camera.up.set(0, 0, 1);
    this.controls.update();
  }

  topView(): void {
    if (!this.model) return;
    this.controls.target.copy(this.modelCentre);
    const d = this.fitDistance();
    this.camera.position.set(this.modelCentre.x, this.modelCentre.y, this.modelCentre.z + d);
    this.camera.up.set(0, 1, 0);
    this.controls.update();
  }

  isoView(): void {
    this.frameModel();
  }

  /**
   * Zoom onto a profile corner. The camera sits on the outward bisector of the
   * two adjacent edges, a little above the upper chamfer, looking at the
   * lid / chamfer / wall junction.
   */
  frameCorner(vertex: number): void {
    if (!this.model) return;
    const poly = this.model.profile;
    const n = poly.points.length;
    const p = poly.points[vertex % n];
    const nPrev = poly.normals[(vertex + n - 1) % n].n;
    const nNext = poly.normals[vertex].n;
    const outward = new THREE.Vector3(nPrev[0] + nNext[0], nPrev[1] + nNext[1], 0);
    if (outward.lengthSq() < 1e-9) outward.set(1, -1, 0);
    outward.normalize();
    const wU = this.model.fit.upper.effective;
    const wL = this.model.fit.lower.effective;
    // Frame the corner region: about half of each adjacent edge plus the full
    // height, viewed from outside along the bisector with a downward tilt.
    const adjacent = Math.min(poly.edgeLengths[(vertex + n - 1) % n], poly.edgeLengths[vertex % n]);
    const corner = new THREE.Vector3(p[0], p[1], (wL + (this.model.height - wU)) / 2);
    // Keep ~a third of each adjacent edge plus the full height in frame.
    const focus = Math.max(
      Math.min(adjacent * 0.42, this.frameRadius * 0.7),
      this.model.height * 0.85,
      Math.max(wU, wL, 1) * 6,
      5,
    );
    const d = (focus / Math.sin((this.camera.fov * Math.PI) / 180 / 2)) * 0.95;
    this.controls.target.copy(corner);
    const dir = outward.multiplyScalar(0.95).add(new THREE.Vector3(0, 0, 0.55)).normalize();
    this.camera.position.copy(corner).add(dir.multiplyScalar(d));
    this.camera.up.set(0, 0, 1);
    this.controls.update();
  }

  // ------------------------------------------------------------------ modes

  setViewMode(mode: ViewMode, showHardEdges = this.showHardEdges, showChamferWire = this.showChamferWire): void {
    this.mode = mode;
    this.showHardEdges = showHardEdges;
    this.showChamferWire = showChamferWire;
    this.litGroup.visible = mode === 'lit';
    this.wireGroup.visible = mode === 'wire';
    if (this.allWire) this.allWire.visible = mode === 'wire';
    if (this.chamferWire) this.chamferWire.visible = mode === 'wire' && showChamferWire;
    if (this.hardEdgeWire) this.hardEdgeWire.visible = mode === 'wire' && showHardEdges;
  }

  getMode(): ViewMode {
    return this.mode;
  }

  // ---------------------------------------------------------------- geometry

  private disposeObject(obj: THREE.Object3D): void {
    obj.traverse((o) => {
      const m = o as THREE.Mesh & { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
      m.geometry?.dispose();
      const mats = m.material;
      if (Array.isArray(mats)) mats.forEach((x) => x.dispose());
      else mats?.dispose();
    });
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length) this.disposeObject(group.children.pop()!);
  }

  private applyRenderMesh(): void {
    if (!this.model) return;
    const rm = buildRenderMesh(this.model, this.smoothing);
    this.renderMesh = rm;
    this.clearGroup(this.litGroup);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(rm.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(rm.normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(rm.indices, 1));
    const colors = new Float32Array(rm.positions.length);
    for (let t = 0; t < rm.parts.length; t++) {
      const c = new THREE.Color(FACE_COLORS[rm.parts[t]] ?? 0x88999f);
      const ids = [rm.indices[t * 3], rm.indices[t * 3 + 1], rm.indices[t * 3 + 2]];
      for (const id of ids) {
        colors[id * 3] = c.r;
        colors[id * 3 + 1] = c.g;
        colors[id * 3 + 2] = c.b;
      }
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const litMesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        metalness: 0.1,
        roughness: 0.44,
        side: THREE.DoubleSide,
      }),
    );
    litMesh.name = 'lit-box';
    this.litGroup.add(litMesh);
    this.litGroup.visible = this.mode === 'lit';
  }

  private lineSegments(points: number[], colors: number[], opacity: number): THREE.LineSegments {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return new THREE.LineSegments(
      g,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity }),
    );
  }

  /** Rebuild wire sets, highlight and section from the current model. */
  private applyHelpers(): void {
    if (!this.model || !this.renderMesh) return;
    const rm = this.renderMesh;
    this.clearGroup(this.wireGroup);
    this.allWire = null;
    this.chamferWire = null;
    this.hardEdgeWire = null;

    const p3 = (i: number): Vec3 => [rm.positions[i * 3], rm.positions[i * 3 + 1], rm.positions[i * 3 + 2]];
    const isChamfer = (part: number) => part === PART.upperChamfer || part === PART.lowerChamfer;

    // Facet diagonals inside a coplanar fan (lid fan, subdivided chamfer band)
    // are geometry artefacts, not surface edges. Collect adjacency keyed by
    // rounded position pairs and keep an edge only when it is a real crease or
    // a boundary, so the wire reads like the part's outlines rather than a
    // spray of triangles.
    interface EdgeInfo {
      a: Vec3;
      b: Vec3;
      part: number;
      normals: Vec3[];
      count: number;
      /** True when at least one adjacent triangle belongs to a chamfer band. */
      touchesChamfer: boolean;
    }
    const edges = new Map<string, EdgeInfo>();
    const keyOf = (v: Vec3) => `${v[0].toFixed(4)},${v[1].toFixed(4)},${v[2].toFixed(4)}`;
    const faceNormals = new Map<number, Vec3>();
    for (let t = 0; t < rm.parts.length; t++) {
      const ids = [rm.indices[t * 3], rm.indices[t * 3 + 1], rm.indices[t * 3 + 2]];
      const a = p3(ids[0]);
      const b = p3(ids[1]);
      const c = p3(ids[2]);
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nx = e1[1] * e2[2] - e1[2] * e2[1];
      const ny = e1[2] * e2[0] - e1[0] * e2[2];
      const nz = e1[0] * e2[1] - e1[1] * e2[0];
      const nl = Math.hypot(nx, ny, nz) || 1;
      faceNormals.set(t, [nx / nl, ny / nl, nz / nl]);
      for (let e = 0; e < 3; e++) {
        const va = p3(ids[e]);
        const vb = p3(ids[(e + 1) % 3]);
        const ka = keyOf(va);
        const kb = keyOf(vb);
        const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const info = edges.get(key);
        if (info) {
          info.count++;
          info.normals.push(faceNormals.get(t)!);
          info.touchesChamfer = info.touchesChamfer || isChamfer(rm.parts[t]);
          if (info.part !== rm.parts[t]) info.part = -1; // crease between parts
        } else {
          edges.set(key, {
            a: va,
            b: vb,
            part: rm.parts[t],
            normals: [faceNormals.get(t)!],
            count: 1,
            touchesChamfer: isChamfer(rm.parts[t]),
          });
        }
      }
    }
    const isSurfaceEdge = (info: EdgeInfo): boolean => {
      // Boundary edge: belongs to a single triangle, always drawn.
      if (info.count === 1) return true;
      // Crease between different parts: drawn.
      if (info.part === -1) return true;
      // Within one part: keep only if the adjacent faces actually bend.
      const n0 = info.normals[0];
      return info.normals.some((n) => n[0] * n0[0] + n[1] * n0[1] + n[2] * n0[2] < 0.9995);
    };

    const allPts: number[] = [];
    const allCols: number[] = [];
    const chamPts: number[] = [];
    const chamCols: number[] = [];
    for (const info of edges.values()) {
      if (!isSurfaceEdge(info)) continue;
      const dim = new THREE.Color(PART_WIRE[Math.max(info.part, 0)] ?? 0x777777);
      allPts.push(info.a[0], info.a[1], info.a[2], info.b[0], info.b[1], info.b[2]);
      allCols.push(dim.r, dim.g, dim.b, dim.r, dim.g, dim.b);
      const hot = info.touchesChamfer;
      if (hot) {
        const bright = new THREE.Color(0xffd27a);
        chamPts.push(info.a[0], info.a[1], info.a[2], info.b[0], info.b[1], info.b[2]);
        chamCols.push(bright.r, bright.g, bright.b, bright.r, bright.g, bright.b);
      }
    }
    this.allWire = this.lineSegments(allPts, allCols, 0.5);
    this.wireGroup.add(this.allWire);
    this.chamferWire = this.lineSegments(chamPts, chamCols, 1);
    this.chamferWire.renderOrder = 1;
    this.wireGroup.add(this.chamferWire);

    // Hard edges: the un-chamfered extrusion corners.
    const hardPositions: number[] = [];
    const n = this.model.profile.points.length;
    const h = this.model.height;
    for (let i = 0; i < n; i++) {
      const a = this.model.profile.points[i];
      const b = this.model.profile.points[(i + 1) % n];
      hardPositions.push(a[0], a[1], 0, b[0], b[1], 0);
      hardPositions.push(a[0], a[1], h, b[0], b[1], h);
      hardPositions.push(a[0], a[1], 0, a[0], a[1], h);
    }
    const hard = new THREE.BufferGeometry();
    hard.setAttribute('position', new THREE.Float32BufferAttribute(hardPositions, 3));
    this.hardEdgeWire = new THREE.LineSegments(
      hard,
      new THREE.LineBasicMaterial({ color: 0xff5252, transparent: true, opacity: 0.95 }),
    );
    this.hardEdgeWire.name = 'hard-edges';
    this.hardEdgeWire.renderOrder = 2;
    this.wireGroup.add(this.hardEdgeWire);

    // The chamfer wire is drawn a hair outside the surface so it is not z-fight
    // with the shaded mesh in lit mode; it is hidden in lit mode anyway.
    this.setViewMode(this.mode, this.showHardEdges, this.showChamferWire);
    this.applySectionAndHighlight();
  }

  // ------------------------------------------------------------- annotations

  setEdgeHighlight(edge: number | null, end: 'both' | 'upper' | 'lower' = 'both'): void {
    this.edgeHighlight = edge;
    this.selectedEnd = end;
    this.applySectionAndHighlight();
  }

  /** Edge used by the section plane, even when the highlight is hidden. */
  setSelectedEdge(edge: number | null): void {
    this.selectedEdge = edge;
    this.applySectionAndHighlight();
  }

  /** Toggle only the transparent cutting plane, keeping the edge highlight. */
  setSectionVisible(visible: boolean): void {
    this.showSection = visible;
    this.applySectionAndHighlight();
  }

  private applySectionAndHighlight(): void {
    this.clearGroup(this.highlightGroup);
    this.clearGroup(this.sectionGroup);
    if (!this.model || this.selectedEdge === null || this.selectedEdge < 0) return;
    const pts = this.model.profile.points;
    const n = pts.length;
    const e = this.selectedEdge % n;
    const a = pts[e];
    const b = pts[(e + 1) % n];
    const h = this.model.height;
    const wU = this.model.fit.upper.effective;
    const wL = this.model.fit.lower.effective;
    const lift = Math.max(this.modelRadius * 0.003, 0.03);

    // Bright strip on the selected edge (outer surface), and the vertical
    // corner lines so the chosen edge is unambiguous in a busy view.
    const hlPoints: number[] = [];
    const push = (z0: number, z1: number) => {
      hlPoints.push(a[0], a[1], z0, b[0], b[1], z0);
      hlPoints.push(a[0], a[1], z0, a[0], a[1], z1);
      hlPoints.push(b[0], b[1], z0, b[0], b[1], z1);
      hlPoints.push(a[0], a[1], z1, b[0], b[1], z1);
    };
    if (this.edgeHighlight !== null) {
      if (this.selectedEnd !== 'lower') push(h - wU, h);
      if (this.selectedEnd !== 'upper') push(0, wL);
      if (this.selectedEnd === 'both') {
        hlPoints.push(a[0], a[1], 0, a[0], a[1], h);
        hlPoints.push(b[0], b[1], 0, b[0], b[1], h);
      }
    }
    if (hlPoints.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(hlPoints, 3));
      const l = new THREE.LineSegments(
        g,
        new THREE.LineBasicMaterial({ color: 0x7dffd4, transparent: true, opacity: 1, depthTest: false }),
      );
      l.renderOrder = 5;
      this.highlightGroup.add(l);
    }

    if (!this.showSection) return;

    // Section quad perpendicular to the edge, spanning the full height.
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const dir: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const dl = Math.hypot(dir[0], dir[1]) || 1;
    // For a CCW polygon the outward normal is (dy, -dx); inward is the negation.
    const inN: Vec2 = [-dir[1] / dl, dir[0] / dl];
    // Extent of the profile along the section normal, measured from the edge
    // midpoint: the quad spans the solid on the inward side and pokes just
    // past the outer surface on the outward side.
    let inward = 0;
    let outward = 0;
    for (const p of pts) {
      const proj = (p[0] - mid[0]) * inN[0] + (p[1] - mid[1]) * inN[1];
      inward = Math.max(inward, proj);
      outward = Math.max(outward, -proj);
    }
    const outPad = Math.max(lift * 3, 0.3);
    const inPad = Math.max(lift * 3, 0.3);
    const c0: Vec3 = [mid[0] - inN[0] * (outward + outPad), mid[1] - inN[1] * (outward + outPad), -lift];
    const c1: Vec3 = [mid[0] + inN[0] * (inward + inPad), mid[1] + inN[1] * (inward + inPad), -lift];
    const c2: Vec3 = [mid[0] + inN[0] * (inward + inPad), mid[1] + inN[1] * (inward + inPad), h + lift];
    const c3: Vec3 = [mid[0] - inN[0] * (outward + outPad), mid[1] - inN[1] * (outward + outPad), h + lift];
    const quad = new THREE.BufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([...c0, ...c1, ...c2, ...c0, ...c2, ...c3], 3));
    quad.computeVertexNormals();
    const plane = new THREE.Mesh(
      quad,
      new THREE.MeshBasicMaterial({
        color: 0x6fe0c0,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.sectionGroup.add(plane);

    const outlinePts = [c0, c1, c1, c2, c2, c3, c3, c0].flat();
    const og = new THREE.BufferGeometry();
    og.setAttribute('position', new THREE.Float32BufferAttribute(outlinePts, 3));
    this.sectionGroup.add(
      new THREE.LineSegments(og, new THREE.LineBasicMaterial({ color: 0x6fe0c0, transparent: true, opacity: 0.8 })),
    );
  }

  // ------------------------------------------------------------------ stats

  stats(): SceneStats {
    let litTriangles = 0;
    const litMesh = this.litGroup.children[0] as THREE.Mesh | undefined;
    if (litMesh?.geometry.index) litTriangles = litMesh.geometry.index.count / 3;
    return {
      litVisible: this.litGroup.visible,
      wireVisible: this.wireGroup.visible,
      litTriangles,
      allWireSegments: this.allWire ? this.allWire.geometry.getAttribute('position').count / 2 : 0,
      chamferWireSegments: this.chamferWire ? this.chamferWire.geometry.getAttribute('position').count / 2 : 0,
      chamferWireVisible: this.chamferWire?.visible ?? false,
      hardEdgeSegments: this.hardEdgeWire ? this.hardEdgeWire.geometry.getAttribute('position').count / 2 : 0,
      hardEdgeVisible: this.hardEdgeWire?.visible ?? false,
      camera: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
    };
  }

  snapshot(): string {
    return this.renderer.domElement.toDataURL('image/png');
  }
}
