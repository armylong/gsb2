/**
 * Render-time smoothing across lid / chamfer / wall faces. Pure data.
 *
 * The mesh generator duplicates vertices per triangle, so the exported mesh is
 * always faceted. This module welds vertices by position, but only across
 * face-pair boundaries the user enabled and only when the dihedral angle is
 * below the crease threshold. It returns indexed geometry with one normal per
 * (position, smoothing island).
 *
 * The lid fan is the reason the probe exists. Its centre vertex is touched
 * only by lid triangles, so a correct smoothing pass keeps the centre normal
 * exactly (0,0,1) no matter how the rim is smoothed — moving the light then
 * changes the flat lid's brightness only through the true lid normal. The
 * "naive" mode below deliberately blends the centre normal with the surrounding
 * chamfer normals, which is what drags flat-lid brightness around as the light
 * moves. The UI reports both numbers next to each other.
 */

import type { BuiltModel, FaceCategory, MeshData, MutVec3, SmoothingSettings, Vec3 } from '../types';
import { PART } from '../types';

const CATEGORY: Record<number, FaceCategory> = {
  [PART.upperCap]: 'lid',
  [PART.lowerCap]: 'lid',
  [PART.upperChamfer]: 'chamfer',
  [PART.lowerChamfer]: 'chamfer',
  [PART.wall]: 'wall',
};

export function categoryOfPart(part: number): FaceCategory {
  return CATEGORY[part] ?? 'wall';
}

export interface ProbeReadout {
  /** Normal used at the lid centre by the chosen smoothing mode. */
  used: Vec3;
  /** Ideal flat-lid normal. */
  ideal: Vec3;
  /** Angle between used and ideal, degrees. */
  tiltDeg: number;
  /** Blended-with-rim normal, present only in naive mode. */
  naive?: Vec3;
  naiveTiltDeg?: number;
}

export interface RenderMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** PART per triangle, for per-face colouring. */
  parts: number[];
  /** Normal at each lid centre under the current mode. */
  probes: { upper: ProbeReadout; lower: ProbeReadout };
  /** Distinct smoothing islands (diagnostic). */
  islands: number;
}

interface Tri {
  ids: [number, number, number];
  part: number;
  category: FaceCategory;
  normal: Vec3;
}

function v3(mesh: MeshData, i: number): Vec3 {
  return [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
export function normalize3(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l < 1e-12 ? [0, 0, 1] : [a[0] / l, a[1] / l, a[2] / l];
}
export function angleBetweenDeg(a: Vec3, b: Vec3): number {
  const d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return (Math.acos(d) * 180) / Math.PI;
}
class UnionFind {
  private parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    let r = i;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[i] !== r) {
      const next = this.parent[i];
      this.parent[i] = r;
      i = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[rb] = ra;
  }
}

function pairAllowed(a: FaceCategory, b: FaceCategory, s: SmoothingSettings): boolean {
  if (a === b) return true;
  const pair = [a, b].sort().join('-');
  if (pair === 'chamfer-lid') return s.lidChamfer;
  if (pair === 'chamfer-wall') return s.chamferWall;
  if (pair === 'lid-wall') return s.wallLid;
  return false;
}

/**
 * Build renderable geometry. When smoothing is off, every triangle keeps its
 * face normal and vertices are not welded at all.
 */
export function buildRenderMesh(model: BuiltModel, settings: SmoothingSettings): RenderMesh {
  const src = model.mesh;
  const triCount = src.indices.length / 3;
  const tris: Tri[] = [];

  for (let t = 0; t < triCount; t++) {
    const ids: [number, number, number] = [src.indices[t * 3], src.indices[t * 3 + 1], src.indices[t * 3 + 2]];
    const a = v3(src, ids[0]);
    const b = v3(src, ids[1]);
    const c = v3(src, ids[2]);
    let n = normalize3(cross(sub(b, a), sub(c, a)));
    if (Math.hypot(n[0], n[1], n[2]) < 0.5) {
      n = normalize3([src.normals[ids[0] * 3], src.normals[ids[0] * 3 + 1], src.normals[ids[0] * 3 + 2]]);
    }
    tris.push({ ids, part: src.parts[t], category: categoryOfPart(src.parts[t]), normal: n });
  }

  const idealU = model.probes.upper.idealNormal;
  const idealL = model.probes.lower.idealNormal;
  /**
   * Worst-case rim bleed: blend the lid normal with the chamfer normal that
   * deviates most from it. Averaging *all* rim normals around a symmetric box
   * cancels the in-plane parts and would hide the effect; the worst neighbour
   * is what makes a flat lid visibly respond to the light azimuth.
   */
  const worstRimNormal = (end: 'upper' | 'lower'): Vec3 => {
    const ideal = end === 'upper' ? idealU : idealL;
    let worst = ideal;
    let worstDot = 1;
    for (const t of tris) {
      if (t.part !== (end === 'upper' ? PART.upperChamfer : PART.lowerChamfer)) continue;
      const d = t.normal[0] * ideal[0] + t.normal[1] * ideal[1] + t.normal[2] * ideal[2];
      if (d < worstDot) {
        worstDot = d;
        worst = t.normal;
      }
    }
    return worst;
  };
  const naive = (end: 'upper' | 'lower'): Vec3 => {
    const ideal = end === 'upper' ? idealU : idealL;
    const rim = worstRimNormal(end);
    return normalize3([ideal[0] + rim[0], ideal[1] + rim[1], ideal[2] + rim[2]]);
  };

  const probeReadout = (end: 'upper' | 'lower'): ProbeReadout => {
    const ideal = end === 'upper' ? idealU : idealL;
    if (!settings.enabled) {
      return { used: ideal, ideal, tiltDeg: 0 };
    }
    if (settings.averageCapCentre) {
      const n = naive(end);
      return {
        used: n,
        ideal,
        tiltDeg: angleBetweenDeg(n, ideal),
        naive: n,
        naiveTiltDeg: angleBetweenDeg(n, ideal),
      };
    }
    return { used: ideal, ideal, tiltDeg: 0 };
  };

  if (!settings.enabled) {
    return {
      positions: new Float32Array(src.positions),
      normals: new Float32Array(src.normals),
      indices: new Uint32Array(src.indices),
      parts: src.parts.slice(),
      probes: { upper: probeReadout('upper'), lower: probeReadout('lower') },
      islands: triCount,
    };
  }

  const nodeKeys = new Map<string, number>();
  const nodeId = new Map<number, number>();
  for (let i = 0; i < src.positions.length / 3; i++) {
    const k = [src.positions[i * 3], src.positions[i * 3 + 1], src.positions[i * 3 + 2]].map((v) => v.toFixed(4)).join(',');
    let nid = nodeKeys.get(k);
    if (nid === undefined) {
      nid = nodeKeys.size;
      nodeKeys.set(k, nid);
    }
    nodeId.set(i, nid);
  }
  const triNodes = tris.map((t) => t.ids.map((i) => nodeId.get(i)!));

  const uf = new UnionFind(triCount);
  const edgeMap = new Map<string, number[]>();
  for (let t = 0; t < triCount; t++) {
    const ns = triNodes[t];
    for (let e = 0; e < 3; e++) {
      const a = ns[e];
      const b = ns[(e + 1) % 3];
      const k = a < b ? `${a}-${b}` : `${b}-${a}`;
      const list = edgeMap.get(k);
      if (list) list.push(t);
      else edgeMap.set(k, [t]);
    }
  }
  const cosThreshold = Math.cos((settings.angleDeg * Math.PI) / 180);
  let islands = triCount;
  for (const list of edgeMap.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = tris[list[i]];
        const b = tris[list[j]];
        if (!pairAllowed(a.category, b.category, settings)) continue;
        const cos = a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2];
        if (cos < cosThreshold) continue;
        const ra = uf.find(list[i]);
        const rb = uf.find(list[j]);
        if (ra !== rb) {
          uf.union(ra, rb);
          islands--;
        }
      }
    }
  }

  const nodeNormalAcc = new Map<string, MutVec3>();
  const nodePos = new Map<number, Vec3>();
  for (let i = 0; i < src.positions.length / 3; i++) {
    const nid = nodeId.get(i)!;
    if (!nodePos.has(nid)) nodePos.set(nid, v3(src, i));
  }
  for (let t = 0; t < triCount; t++) {
    const root = uf.find(t);
    for (const nid of triNodes[t]) {
      const key = `${nid}|${root}`;
      const acc = nodeNormalAcc.get(key) ?? ([0, 0, 0] as MutVec3);
      const n = tris[t].normal;
      nodeNormalAcc.set(key, [acc[0] + n[0], acc[1] + n[1], acc[2] + n[2]]);
    }
  }

  const vertexOf = new Map<string, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const indexFor = (nid: number, root: number, override?: Vec3): number => {
    const key = `${nid}|${root}`;
    const existing = vertexOf.get(key);
    if (existing !== undefined) {
      if (override) {
        normals[existing * 3] = override[0];
        normals[existing * 3 + 1] = override[1];
        normals[existing * 3 + 2] = override[2];
      }
      return existing;
    }
    const acc = override ?? normalize3(nodeNormalAcc.get(key) ?? [0, 0, 1]);
    const p = nodePos.get(nid)!;
    const idx = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    normals.push(acc[0], acc[1], acc[2]);
    vertexOf.set(key, idx);
    return idx;
  };
  for (let t = 0; t < triCount; t++) {
    const root = uf.find(t);
    for (const nid of triNodes[t]) indices.push(indexFor(nid, root));
  }

  if (settings.averageCapCentre) {
    for (const end of ['upper', 'lower'] as const) {
      const centrePos = model.probes[end].position;
      const centreNode = nodeKeys.get(centrePos.map((v) => v.toFixed(4)).join(','));
      if (centreNode === undefined) continue;
      const n = naive(end);
      for (let t = 0; t < triCount; t++) {
        if (!triNodes[t].includes(centreNode)) continue;
        const root = uf.find(t);
        indexFor(centreNode, root, n);
      }
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    parts: src.parts.slice(),
    probes: { upper: probeReadout('upper'), lower: probeReadout('lower') },
    islands,
  };
}

/**
 * Relative brightness with normal n under a directional light coming from
 * `from` (pointing away from the surface), plus ambient. The 3D view uses the
 * same convention so the readout matches what is seen.
 */
export function lambert(n: Vec3, from: Vec3, ambient = 0.22): number {
  const l = normalize3(from);
  const d = Math.max(0, n[0] * l[0] + n[1] * l[1] + n[2] * l[2]);
  return ambient + (1 - ambient) * d;
}
