/**
 * Convex extruded box mesher with 45° chamfers on the upper and lower lids.
 * No three.js, no DOM: the browser app and the headless validator share it.
 *
 * A "chamfer" here is the standard moulding-style cut: the lid face is inset
 * uniformly by `width` mm in the XY plane at z = h (upper) or z = 0 (lower),
 * and the wall stops `width` mm short of that face in Z. The chamfer band
 * connects the inset lid edge to the shortened wall edge, sloping outward and
 * down (upper) / outward and up (lower) at 45°. Subdividing the band into
 * `segments` rings does not change the surface, only the triangle density.
 *
 * The lid face is a fan around its centroid. The centroid vertex is authored
 * with the exact flat normal, which is what keeps rim normals from bleeding
 * into the middle of the lid under crease-based smoothing; the UI probes that
 * vertex to prove it.
 *
 * All vertices are duplicated per triangle so that every triangle owns its
 * face normal. The renderer welds by position when a smoothing mode asks for
 * it, so smoothing is a render-time choice, not a geometry-time one.
 */

import { PART } from '../types';
import type { BuiltModel, CapProbe, ChamferFit, ConvexPoly, MeshData, Vec2, Vec3 } from '../types';
import { insetPoints, polygonCentroid } from '../geometry/polygon';

/** Widths below this are treated as "no chamfer" to avoid sliver triangles. */
export const MIN_WIDTH = 1e-4;
/** A wall band shorter than this is omitted entirely. */
const MIN_BAND = 1e-6;

type Tri = readonly [Vec3, Vec3, Vec3];

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize3(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l < 1e-12 ? [0, 0, 0] : [v[0] / l, v[1] / l, v[2] / l];
}
function faceNormal(t: Tri): Vec3 {
  return normalize3(cross3(sub3(t[1], t[0]), sub3(t[2], t[0])));
}
function normal2(n: Vec2, z: number): Vec3 {
  return normalize3([n[0], n[1], z]);
}
function withZ(p: Vec2, z: number): Vec3 {
  return [p[0], p[1], z];
}
function lerp3(a: Vec3, b: Vec3, f: number): Vec3 {
  if (f <= 0) return a;
  if (f >= 1) return b;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

interface CapDraw {
  part: number;
  triStart: number;
  triCount: number;
  centre: Vec3;
}

class MeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  indices: number[] = [];
  parts: number[] = [];
  capDraws: CapDraw[] = [];

  addTri(t: Tri, part: number, normal?: Vec3): void {
    const base = this.positions.length / 3;
    const n = normal ?? faceNormal(t);
    for (const p of t) this.positions.push(p[0], p[1], p[2]);
    for (let k = 0; k < 3; k++) this.normals.push(n[0], n[1], n[2]);
    this.indices.push(base, base + 1, base + 2);
    this.parts.push(part);
  }

  addQuad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, part: number, normal?: Vec3): void {
    // a-b-c-d must be cyclic around an outward-facing quad.
    this.addTri([a, b, c], part, normal);
    this.addTri([a, c, d], part, normal);
  }

  toMesh(): MeshData {
    return {
      positions: this.positions,
      indices: this.indices,
      normals: this.normals,
      parts: this.parts,
    };
  }
}

function addLidFan(b: MeshBuilder, ring: readonly Vec2[], z: number, up: boolean, part: number): CapProbe {
  const centre2 = polygonCentroid(ring);
  const normal: Vec3 = up ? [0, 0, 1] : [0, 0, -1];
  const centre: Vec3 = [centre2[0], centre2[1], z];
  const n = ring.length;
  const triStart = b.indices.length / 3;
  for (let i = 0; i < n; i++) {
    const a = withZ(ring[i], z);
    const c = withZ(ring[(i + 1) % n], z);
    // A CCW ring plus an interior fan point stays CCW seen from +Z.
    b.addTri(up ? [a, c, centre] : [a, centre, c], part, normal);
  }
  b.capDraws.push({ part, triStart, triCount: n, centre });
  return {
    position: centre,
    normal,
    idealNormal: normal,
    cap: { part, triStart, triCount: n },
  };
}

/**
 * Chamfer band. `inset` is the lid ring (inner), `profile.points` the outline
 * (outer). Upper runs from z = h down to z = h - width, lower from z = 0 up to
 * z = width. Ring fraction f = 0 is always the inner/lid ring.
 */
function addChamfer(
  b: MeshBuilder,
  profile: ConvexPoly,
  inset: readonly Vec2[],
  width: number,
  segments: number,
  height: number,
  up: boolean,
  part: number,
): void {
  const n = profile.points.length;
  const segs = Math.max(1, Math.round(segments));
  const zLid = up ? height : 0;
  const zWall = up ? height - width : width;
  const zSign = up ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const normal = normal2(profile.normals[i].n, zSign);
    for (let s = 0; s < segs; s++) {
      const f0 = s / segs;
      const f1 = (s + 1) / segs;
      const a0 = lerp3(withZ(inset[i], zLid), withZ(profile.points[i], zWall), f0);
      const b0 = lerp3(withZ(inset[j], zLid), withZ(profile.points[j], zWall), f0);
      const a1 = lerp3(withZ(inset[i], zLid), withZ(profile.points[i], zWall), f1);
      const b1 = lerp3(withZ(inset[j], zLid), withZ(profile.points[j], zWall), f1);
      // Outward winding: upper band faces up+outward, lower faces down+outward.
      if (up) b.addQuad(a0, a1, b1, b0, part, normal);
      else b.addQuad(a0, b0, b1, a1, part, normal);
    }
  }
}

function addWall(b: MeshBuilder, profile: ConvexPoly, zBottom: number, zTop: number, part: number): void {
  if (zTop - zBottom < MIN_BAND) return;
  const n = profile.points.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const p = profile.points[i];
    const q = profile.points[j];
    const normal: Vec3 = [profile.normals[i].n[0], profile.normals[i].n[1], 0];
    const bottom0 = withZ(p, zBottom);
    const bottom1 = withZ(q, zBottom);
    const top0 = withZ(p, zTop);
    const top1 = withZ(q, zTop);
    b.addQuad(bottom0, bottom1, top1, top0, part, normal);
  }
}

/** Build the complete closed box mesh and the fit/probe metadata. */
export function buildModel(poly: ConvexPoly, height: number, fit: ChamferFit): BuiltModel {
  const h = Math.max(0, height);
  const wU = fit.upper.effective > MIN_WIDTH ? fit.upper.effective : 0;
  const wL = fit.lower.effective > MIN_WIDTH ? fit.lower.effective : 0;
  const upperInset = wU > 0 ? insetPoints(poly.points, wU) : poly.points.map((p) => [p[0], p[1]] as Vec2);
  const lowerInset = wL > 0 ? insetPoints(poly.points, wL) : poly.points.map((p) => [p[0], p[1]] as Vec2);

  const b = new MeshBuilder();
  const upperProbe = addLidFan(b, upperInset, h, true, PART.upperCap);
  const lowerProbe = addLidFan(b, lowerInset, 0, false, PART.lowerCap);
  if (wU > 0) addChamfer(b, poly, upperInset, wU, fit.upper.segments, h, true, PART.upperChamfer);
  if (wL > 0) addChamfer(b, poly, lowerInset, wL, fit.lower.segments, h, false, PART.lowerChamfer);
  addWall(b, poly, wL, h - wU, PART.wall);

  const clampedEdges = [
    ...fit.upper.clampedEdges.map((e) => ({ end: 'upper' as const, edge: e })),
    ...fit.lower.clampedEdges.map((e) => ({ end: 'lower' as const, edge: e })),
  ];

  return {
    profile: poly,
    height: h,
    fit,
    mesh: b.toMesh(),
    insets: { upper: upperInset, lower: lowerInset },
    probes: { upper: upperProbe, lower: lowerProbe },
    clampedEdges: [...new Set(clampedEdges.map((c) => c.edge))],
  };
}
