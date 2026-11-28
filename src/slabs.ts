import * as THREE from 'three';
import type { SlabConfig } from './physics';
import { createSlabMaterial, updateSlabMaterial } from './materials';

/**
 * 一块样板的运行时对象：anchor（可被 TransformControls 操纵）下挂
 * 盒体网格（乘法混合背面）和白色边线。
 * 尺寸变化时重建几何；颜色/吸收变化只更新 uniform。
 */
export class SlabRuntime {
  readonly config: SlabConfig;
  readonly mesh: THREE.Mesh;
  readonly edges: THREE.LineSegments;
  private readonly material: THREE.ShaderMaterial;
  private boxGeometry: THREE.BoxGeometry;
  private edgeGeometry: THREE.EdgesGeometry;

  constructor(config: SlabConfig) {
    this.config = config;
    this.material = createSlabMaterial(config);
    this.boxGeometry = this.buildBox();
    this.edgeGeometry = new THREE.EdgesGeometry(this.boxGeometry, 1);

    this.mesh = new THREE.Mesh(this.boxGeometry, this.material);
    this.mesh.renderOrder = 10; // 先地板后样板；样板之间乘法混合，顺序无关
    this.mesh.userData.slabId = config.id;

    this.edges = new THREE.LineSegments(
      this.edgeGeometry,
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.6,
      }),
    );
    this.edges.renderOrder = 20;

    config.anchor.add(this.mesh, this.edges);
    this.applyEnabled();
  }

  private buildBox(): THREE.BoxGeometry {
    const c = this.config;
    return new THREE.BoxGeometry(c.width, c.thickness, c.depth);
  }

  /** 宽/厚/深或厚度倍率变化后重建几何 */
  rebuildGeometry(): void {
    const oldBox = this.boxGeometry;
    const oldEdges = this.edgeGeometry;
    this.boxGeometry = this.buildBox();
    this.edgeGeometry = new THREE.EdgesGeometry(this.boxGeometry, 1);
    this.mesh.geometry = this.boxGeometry;
    this.edges.geometry = this.edgeGeometry;
    oldBox.dispose();
    oldEdges.dispose();
  }

  /** 每帧同步矩阵、半尺寸、吸收系数与可见性 */
  update(): void {
    updateSlabMaterial(this.material, this.config);
    this.applyEnabled();
  }

  private applyEnabled(): void {
    this.mesh.visible = this.config.enabled;
    this.edges.visible = this.config.enabled;
  }

  dispose(): void {
    this.boxGeometry.dispose();
    this.edgeGeometry.dispose();
    this.material.dispose();
    (this.edges.material as THREE.Material).dispose();
  }
}
