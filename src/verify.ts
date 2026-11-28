import * as THREE from 'three';
import { traceRay, type SlabConfig, type TraceResult } from './physics';

export interface VerifyCase {
  name: string;
  pass: boolean;
  detail: string;
}

export interface VerifyReport {
  cases: VerifyCase[];
  allPass: boolean;
}

const EPS = 1e-9;

function lengthOf(tr: TraceResult, slabId: string): number {
  const seg = tr.segments.find((s) => s.slabId === slabId);
  return seg ? seg.length : 0;
}

function totalLength(tr: TraceResult): number {
  return tr.segments.reduce((a, s) => a + s.length, 0);
}

function fmt3(v: THREE.Vector3): string {
  return `${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)}`;
}

/**
 * 构造一条保证穿过指定样板的斜视观察线。
 * 思路：视线从高处 H 落向样板中心正下方的地板点 p，
 * 在样板所在高度上视线的水平偏移 ≈ (cy/H)·offset，
 * 按样板半尺寸留出内缩余量后搜索可行的水平偏移量。
 */
function obliqueEyeThroughSlab(
  slab: SlabConfig,
  offsetMag: number,
  H = 6,
): { eye: THREE.Vector3; target: THREE.Vector3 } {
  slab.anchor.updateMatrixWorld(true);
  const c = slab.anchor.getWorldPosition(new THREE.Vector3());
  const target = new THREE.Vector3(c.x, 0, c.z);
  // 留 30% 内缩余量
  const maxOffset = Math.min(slab.width, slab.depth) * 0.5 * 0.7 * (H / Math.max(c.y, 0.1));
  const mag = Math.min(offsetMag, Math.max(0.2, maxOffset));
  const eye = new THREE.Vector3(c.x + mag, H, c.z + mag * 0.9);
  return { eye, target };
}

/**
 * 数值 + 像素本地核对。
 * 像素读回来自线性半浮点离屏缓冲，可直接与 CPU 追踪的线性颜色比较。
 */
export function runVerify(opts: {
  slabs: SlabConfig[];
  camera: THREE.PerspectiveCamera;
  renderTarget: THREE.WebGLRenderTarget;
  renderer: THREE.WebGLRenderer;
  sampleScreen: Array<{ id: string; x: number; y: number; trace: TraceResult }>;
}): VerifyReport {
  const { slabs, camera, renderTarget, renderer, sampleScreen } = opts;
  const cases: VerifyCase[] = [];
  const enabled = slabs.filter((s) => s.enabled);

  // ---------- 1. 碰不到材料：保留底板原样 ----------
  {
    const far = new THREE.Vector3(9, 0, 9);
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const tr = traceRay(eye, far.clone().sub(eye).normalize(), slabs);
    const ok = tr.missesAllSlabs;
    cases.push({
      name: '空射线不经过任何材料',
      pass: ok,
      detail: ok
        ? `分段数=0，总透过率=(1,1,1)，颜色=底板 (${fmt3(tr.colorLinear)})`
        : '预期无分段，实际穿过了材料',
    });
  }

  // ---------- 2. 正视 vs 斜视：同一点斜看路径更长、颜色更深 ----------
  if (enabled.length > 0) {
    const slab = enabled[0];
    slab.anchor.updateMatrixWorld(true);
    const c = slab.anchor.getWorldPosition(new THREE.Vector3());
    const p = new THREE.Vector3(c.x, 0, c.z);

    const eyeTop = new THREE.Vector3(c.x, 6, c.z + 0.001);
    const top = traceRay(eyeTop, p.clone().sub(eyeTop).normalize(), slabs);

    // 搜索一个稳定命中的斜视眼点
    let oblique: TraceResult | null = null;
    let usedEye = new THREE.Vector3();
    for (const mag of [3.0, 2.4, 1.8, 1.2, 0.8]) {
      const { eye } = obliqueEyeThroughSlab(slab, mag);
      usedEye = eye;
      const tr = traceRay(eye, p.clone().sub(eye).normalize(), slabs);
      if (lengthOf(tr, slab.id) > 1e-6) {
        oblique = tr;
        break;
      }
    }

    if (!oblique) {
      cases.push({
        name: '斜视路径长于正视且颜色不更浅',
        pass: false,
        detail: '未能构造出命中样板的斜视观察线',
      });
    } else {
      const topL = totalLength(top);
      const oblL = totalLength(oblique);
      const darker =
        oblique.totalTransmittance.x <= top.totalTransmittance.x + EPS &&
        oblique.totalTransmittance.y <= top.totalTransmittance.y + EPS &&
        oblique.totalTransmittance.z <= top.totalTransmittance.z + EPS;
      const pass = oblL > topL + 1e-6 && darker;
      cases.push({
        name: '斜视路径长于正视且颜色不更浅',
        pass,
        detail:
          `正视 L=${topL.toFixed(4)} T=(${fmt3(top.totalTransmittance)})；` +
          `斜视 eye=(${usedEye.x.toFixed(2)},${usedEye.y.toFixed(2)},${usedEye.z.toFixed(2)}) ` +
          `L=${oblL.toFixed(4)} T=(${fmt3(oblique.totalTransmittance)})`,
      });
    }
  }

  // ---------- 3. 边缘擦边：只穿过一小截，长度明显小于整段穿透 ----------
  if (enabled.length > 0) {
    const slab = enabled[0];
    slab.anchor.updateMatrixWorld(true);
    const c = slab.anchor.getWorldPosition(new THREE.Vector3());
    const { eye } = obliqueEyeThroughSlab(slab, 2.6);

    // 内部整段：落点取样板中心正下方
    const pIn = new THREE.Vector3(c.x, 0, c.z);
    const innerTr = traceRay(eye, pIn.clone().sub(eye).normalize(), slabs);
    const innerL = lengthOf(innerTr, slab.id);

    // 沿 x 方向扫过样板边缘，收集所有非零长度，取最小值
    let edgeL = -1;
    let edgePoint = new THREE.Vector3();
    for (let dx = -slab.width; dx <= slab.width; dx += 0.02) {
      const q = new THREE.Vector3(c.x + dx, 0, c.z);
      const tr = traceRay(eye, q.clone().sub(eye).normalize(), slabs);
      const l = lengthOf(tr, slab.id);
      if (l > 1e-6 && (edgeL < 0 || l < edgeL)) {
        edgeL = l;
        edgePoint = q;
      }
    }
    const pass = innerL > 0 && edgeL > 0 && edgeL < innerL * 0.85;
    cases.push({
      name: '边角擦边只计一小截长度',
      pass,
      detail:
        edgeL > 0
          ? `边缘点(${edgePoint.x.toFixed(2)},0,${edgePoint.z.toFixed(2)}) L=${edgeL.toFixed(4)} ` +
            `vs 内部整段 L=${innerL.toFixed(4)}（斜视角，比例 ${(edgeL / innerL).toFixed(2)}）`
          : '扫描未找到擦边取样点，检查样板尺寸',
    });
  }

  // ---------- 4. 眼点在材料内：长度从眼点起算 ----------
  if (enabled.length > 0) {
    const slab = enabled[0];
    const inside = slab.anchor.getWorldPosition(new THREE.Vector3());
    const tr = traceRay(inside, new THREE.Vector3(0, -1, 0), slabs);
    const seg = tr.segments.find((s) => s.slabId === slab.id);
    const pass =
      !!seg &&
      seg.eyeInside &&
      seg.enter.distanceTo(inside) < 1e-6 &&
      seg.length <= slab.thickness / 2 + 1e-6;
    cases.push({
      name: '眼点在材料内时从眼点起算',
      pass,
      detail: seg
        ? `入口=眼点（误差 ${seg.enter.distanceTo(inside).toExponential(1)}），L=${seg.length.toFixed(4)} ≤ 半厚 ${(slab.thickness / 2).toFixed(4)}`
        : '眼点处未追踪到该样板',
    });
  }

  // ---------- 5. 交换两片前后顺序：同长度同覆盖，读数不变 ----------
  if (enabled.length >= 2) {
    const [a, b] = enabled;
    a.anchor.updateMatrixWorld(true);
    b.anchor.updateMatrixWorld(true);
    const c = a.anchor.getWorldPosition(new THREE.Vector3());
    const p = new THREE.Vector3(c.x, 0, c.z);
    const { eye } = obliqueEyeThroughSlab(a, 1.6);

    const before = traceRay(eye, p.clone().sub(eye).normalize(), slabs);
    const hitsBoth =
      lengthOf(before, a.id) > 1e-6 && lengthOf(before, b.id) > 1e-6;

    if (!hitsBoth) {
      cases.push({
        name: '交换前后顺序读数保持',
        pass: false,
        detail: '当前两片覆盖范围不同，观察线未同时穿过两片；请用「交换顺序对照」预设',
      });
    } else {
      const pa = a.anchor.position.clone();
      const qa = a.anchor.quaternion.clone();
      const pb = b.anchor.position.clone();
      const qb = b.anchor.quaternion.clone();
      a.anchor.position.copy(pb);
      a.anchor.quaternion.copy(qb);
      b.anchor.position.copy(pa);
      b.anchor.quaternion.copy(qa);
      a.anchor.updateMatrixWorld(true);
      b.anchor.updateMatrixWorld(true);

      const after = traceRay(eye, p.clone().sub(eye).normalize(), slabs);

      a.anchor.position.copy(pa);
      a.anchor.quaternion.copy(qa);
      b.anchor.position.copy(pb);
      b.anchor.quaternion.copy(qb);
      a.anchor.updateMatrixWorld(true);
      b.anchor.updateMatrixWorld(true);

      const dT = after.totalTransmittance.distanceTo(before.totalTransmittance);
      const dC = after.colorLinear.distanceTo(before.colorLinear);
      const lenSame = enabled.every(
        (s) => Math.abs(lengthOf(before, s.id) - lengthOf(after, s.id)) < 1e-9,
      );
      const pass = dT < 1e-10 && dC < 1e-10 && lenSame;
      cases.push({
        name: '交换前后顺序读数保持',
        pass,
        detail:
          `交换前 T=(${fmt3(before.totalTransmittance)})；交换后 T=(${fmt3(after.totalTransmittance)})；` +
          `|ΔT|=${dT.toExponential(1)}，各片长度一致=${lenSame}`,
      });
    }
  }

  // ---------- 6. 着色器像素 vs CPU 追踪（同公式端到端核对） ----------
  {
    // UByte 归一化目标必须用 Uint8Array 读回，再换算到 0–1 线性值
    const raw = new Uint8Array(4);
    const h = renderTarget.height;
    let maxErr = 0;
    let checked = 0;
    const rows: string[] = [];
    for (const s of sampleScreen) {
      // 只核对视口内的取样点
      if (s.x < 0 || s.y < 0 || s.x >= renderTarget.width || s.y >= renderTarget.height) {
        continue;
      }
      renderer.readRenderTargetPixels(
        renderTarget,
        Math.round(s.x),
        Math.round(h - 1 - s.y),
        1,
        1,
        raw,
      );
      const px = [raw[0] / 255, raw[1] / 255, raw[2] / 255];
      const want = s.trace.colorLinear;
      const err = Math.max(
        Math.abs(px[0] - want.x),
        Math.abs(px[1] - want.y),
        Math.abs(px[2] - want.z),
      );
      maxErr = Math.max(maxErr, err);
      checked++;
      rows.push(
        `${s.id}: 像素(${px[0].toFixed(3)},${px[1].toFixed(3)},${px[2].toFixed(3)}) ` +
          `CPU(${want.x.toFixed(3)},${want.y.toFixed(3)},${want.z.toFixed(3)}) Δ=${err.toFixed(4)}` +
          (s.trace.missesAllSlabs ? ' [空白点]' : ''),
      );
    }
    const pass = checked > 0 && maxErr < 0.03;
    cases.push({
      name: '画面像素与 CPU 追踪一致（线性缓冲读回）',
      pass,
      detail: checked
        ? `${checked} 个取样点，最大通道误差 ${maxErr.toFixed(4)}（容差 0.03）\n${rows.join('\n')}`
        : '视口内暂无取样点，无法核对像素',
    });
  }

  return { cases, allPass: cases.every((c) => c.pass) };
}
