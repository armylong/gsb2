import * as THREE from 'three';

/**
 * 解析式波场:若干正弦分量的叠加。
 * 高度与法线都有解析式,唯一状态是时间 t ——
 * 因此暂停 / 拖时间 / 单步看到的永远是同一个确定的水面。
 */
interface WaveComponent {
  amp: number;      // 相对振幅(乘上全局波幅)
  k: number;        // 波数 2π/λ
  omega: number;    // 角频率
  dx: number;       // 传播方向(单位向量)
  dz: number;
  phi: number;      // 初相
}

const COMPONENTS: WaveComponent[] = (() => {
  const defs = [
    { amp: 1.0, len: 0.90, dir: [1.0, 0.2], speed: 0.55, phi: 0.0 },
    { amp: 0.60, len: 0.55, dir: [-0.7, 1.0], speed: 0.45, phi: 1.7 },
    { amp: 0.45, len: 0.38, dir: [0.3, -1.0], speed: 0.40, phi: 3.9 },
    { amp: 0.30, len: 0.27, dir: [1.0, 1.0], speed: 0.35, phi: 2.4 },
    { amp: 0.20, len: 0.18, dir: [-1.0, 0.4], speed: 0.50, phi: 5.1 },
  ];
  return defs.map((d) => {
    const l = Math.hypot(d.dir[0], d.dir[1]);
    const k = (2 * Math.PI) / d.len;
    return { amp: d.amp, k, omega: k * d.speed, dx: d.dir[0] / l, dz: d.dir[1] / l, phi: d.phi };
  });
})();

export class WaterField {
  /** 全局波幅(场景单位),0 = 全平 */
  amplitude = 0.025;

  height(x: number, z: number, t: number): number {
    const a = this.amplitude;
    if (a === 0) return 0;
    let h = 0;
    for (const c of COMPONENTS) {
      h += c.amp * Math.sin(c.k * (c.dx * x + c.dz * z) - c.omega * t + c.phi);
    }
    return a * h;
  }

  /** 指向上方(+y)的单位法线 */
  normal(x: number, z: number, t: number, out = new THREE.Vector3()): THREE.Vector3 {
    const a = this.amplitude;
    if (a === 0) return out.set(0, 1, 0);
    let dhdx = 0;
    let dhdz = 0;
    for (const c of COMPONENTS) {
      const cos = Math.cos(c.k * (c.dx * x + c.dz * z) - c.omega * t + c.phi);
      dhdx += c.amp * c.k * c.dx * cos;
      dhdz += c.amp * c.k * c.dz * cos;
    }
    return out.set(-a * dhdx, 1, -a * dhdz).normalize();
  }
}
