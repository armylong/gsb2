/**
 * Shared data shapes. Pure data only: imported by browser code *and* by the
 * headless validator, so nothing here may depend on three.js or the DOM.
 *
 * Convention: profile is a convex polygon in XY, CCW seen from +Z, extruded
 * along +Z, units in millimetres. The upper lid is at z = height, the lower
 * lid at z = 0.
 */

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type MutVec3 = [number, number, number];

/** Outward unit normal of a polygon edge plus that edge's line offset. */
export interface EdgeNormal {
  n: Vec2;
  /** d such that every point p of the edge satisfies dot(n, p) = d. */
  d: number;
}

export interface ConvexPoly {
  points: Vec2[];
  /** normals[i] is the outward normal of edge i -> i+1. */
  normals: EdgeNormal[];
  edgeLengths: number[];
  /** Interior angle at each vertex, radians. */
  interiorAngles: number[];
  /** cot(interior / 2) per vertex: inset cost along the adjacent edges. */
  cornerCot: number[];
  /** Largest uniform inset that keeps edge i at positive length, mm. */
  perEdgeClearance: number[];
  area: number;
  perimeter: number;
}

export type ProfileIssueCode =
  | 'too-few-points'
  | 'non-finite'
  | 'duplicate-point'
  | 'zero-area'
  | 'degenerate-edge'
  | 'ccw'
  | 'concave'
  | 'clearance';

export interface ProfileIssue {
  code: ProfileIssueCode;
  severity: 'error' | 'warning';
  message: string;
  /** Profile vertex indices to highlight. */
  points?: number[];
  /** Profile edge index, when the issue is about an edge. */
  edge?: number;
  /** Ranking magnitude: mm, mm² or radians. */
  severityValue?: number;
}

export interface ProfileValidationResult {
  ok: boolean;
  errors: ProfileIssue[];
  warnings: ProfileIssue[];
  /** Magnitude of the worst reflex turn; 0 for a convex CCW profile. */
  convexityError: number;
  /** Uniform chamfer the whole profile can hold, floored to 0.001 mm. */
  maxChamfer: number;
  /** Cleaned points when there are no errors, otherwise empty. */
  points: Vec2[];
}

/** Chamfer request for one end. Width is the horizontal (and 45° vertical) leg. */
export interface EndConfig {
  width: number;
  /** Subdivision bands across the chamfer strip. */
  segments: number;
}

/** One end after clamping against an edge limit and the height budget. */
export interface EndFit {
  requested: number;
  /** Width the mesh actually uses, mm. */
  effective: number;
  /** Global edge limit shared by all edges of this end, mm. */
  clearanceLimit: number;
  /** Set when this end was reduced by the height budget. */
  heightClamped: boolean;
  /** True when effective < requested. */
  clamped: boolean;
  /** Edges whose own limit or the height budget is below the requested width. */
  clampedEdges: number[];
  /** Per-edge chamfer limit, mm. NO_LIMIT for effectively unbounded edges. */
  perEdgeLimit: number[];
  segments: number;
}

export const NO_LIMIT = 1e9;

export interface ChamferFit {
  upper: EndFit;
  lower: EndFit;
  /** Straight wall band left between the two chamfers, mm. */
  wallBand: number;
  /** Height the two ends share, mm. */
  bandLimit: number;
  /** Global per-edge limit: the tightest edge, mm. */
  clearanceLimit: number;
  /** True when the height budget forced a reduction. */
  heightClamped: boolean;
}

/** Mesh part tags, one per triangle. */
export const PART = {
  upperCap: 0,
  upperChamfer: 1,
  wall: 2,
  lowerChamfer: 3,
  lowerCap: 4,
} as const;

export type MeshPart = (typeof PART)[keyof typeof PART];

export const PART_LABELS: Record<number, string> = {
  [PART.upperCap]: '上盖面',
  [PART.upperChamfer]: '上盖倒角',
  [PART.wall]: '直边',
  [PART.lowerChamfer]: '下盖倒角',
  [PART.lowerCap]: '下盖面',
};

/** Face category used by crease smoothing rules. */
export type FaceCategory = 'lid' | 'chamfer' | 'wall';

/** Mesh in the previewer's convention: outward CCW triangles, unit normals. */
export interface MeshData {
  positions: number[];
  indices: number[];
  normals: number[];
  /** One PART value per triangle. */
  parts: number[];
}

export interface CapProbe {
  position: Vec3;
  /** Authored normal at the lid centre vertex. */
  normal: Vec3;
  /** Flat-correct lid normal: (0,0,1) upper, (0,0,-1) lower. */
  idealNormal: Vec3;
  /** Lid fan extent in the mesh (for render-time probes). */
  cap: { part: number; triStart: number; triCount: number };
}

/** Render-time crease smoothing across lid, chamfer and wall faces. */
export interface SmoothingSettings {
  enabled: boolean;
  /** Faces whose dihedral is at or below this angle may be welded. */
  angleDeg: number;
  /** Boundary pair toggles. */
  lidChamfer: boolean;
  chamferWall: boolean;
  wallLid: boolean;
  /**
   * Deliberately wrong mode for the lid-centre probe: average the centre
   * vertex normal with its rim vertices, letting edge normals drag the flat
   * lid's brightness. Used to show the difference the probe is looking for.
   */
  averageCapCentre: boolean;
}

export interface BuiltModel {
  profile: ConvexPoly;
  height: number;
  fit: ChamferFit;
  mesh: MeshData;
  insets: { upper: Vec2[]; lower: Vec2[] };
  probes: { upper: CapProbe; lower: CapProbe };
  /** Profile edges whose chamfer had to be clamped at either end. */
  clampedEdges: number[];
}

/** Export payload. Both lids' configs *and* the generated mesh are embedded so
 *  the file can be re-opened and still show the upper/lower lids and chamfers. */
export interface ExportPayload {
  version: 1;
  generatedAt: string;
  unit: 'mm';
  profile: { points: Vec2[]; height: number };
  upper: EndConfig;
  lower: EndConfig;
  fit: ChamferFit;
  smoothing: SmoothingSettings;
  selectedEdge: number;
  /** True counts let the importer verify the rebuild kept both lids/chamfers. */
  partTriangles: Record<string, number>;
  mesh: MeshData;
}

export interface ImportResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  payload?: ExportPayload;
  /** Rebuilt model, when the profile and configs in the payload are usable. */
  model?: BuiltModel;
  /** True when the embedded mesh was identical to the rebuilt one. */
  meshVerified?: boolean;
}
