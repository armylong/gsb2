/**
 * Mesh export and re-import. Pure data; no three.js, no DOM.
 *
 * The exported JSON carries both lids' chamfer configs *and* the generated
 * mesh, plus per-part triangle counts. On import we validate the profile,
 * rebuild the model and compare the rebuilt mesh against the embedded one, so
 * a file that silently lost the lower lid or its chamfer fails loudly instead
 * of opening into a half-shaped box.
 */

import type {
  BuiltModel,
  ChamferFit,
  EndConfig,
  ExportPayload,
  ImportResult,
  MeshData,
  SmoothingSettings,
  Vec2,
} from '../types';
import { PART, PART_LABELS } from '../types';
import { analyzePolygon, validateProfile } from '../geometry/polygon';
import { computeFit } from './fit';
import { buildModel } from './mesh';

export function partTriangleCounts(mesh: MeshData): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const part of Object.values(PART)) counts[PART_LABELS[part]] = 0;
  for (const p of mesh.parts) counts[PART_LABELS[p]] = (counts[PART_LABELS[p]] ?? 0) + 1;
  return counts;
}

export interface ExportInput {
  model: BuiltModel;
  upper: EndConfig;
  lower: EndConfig;
  smoothing: SmoothingSettings;
  selectedEdge: number;
}

export function makeExportPayload(input: ExportInput): ExportPayload {
  const { model } = input;
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    unit: 'mm',
    profile: { points: model.profile.points.map((p) => [p[0], p[1]] as Vec2), height: model.height },
    upper: { ...input.upper },
    lower: { ...input.lower },
    fit: model.fit,
    smoothing: { ...input.smoothing },
    selectedEdge: input.selectedEdge,
    partTriangles: partTriangleCounts(model.mesh),
    mesh: model.mesh,
  };
}

export function exportToJson(input: ExportInput): string {
  return JSON.stringify(makeExportPayload(input), null, 2);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readEnd(v: unknown, label: string, errors: string[]): EndConfig | null {
  if (!isObject(v)) {
    errors.push(`${label} 缺失或不是对象。`);
    return null;
  }
  const width = v.width;
  const segments = v.segments;
  if (typeof width !== 'number' || !Number.isFinite(width) || width < 0) {
    errors.push(`${label}.width 必须是 >= 0 的数字，实际是 ${String(width)}。`);
    return null;
  }
  if (typeof segments !== 'number' || !Number.isInteger(segments) || segments < 1 || segments > 64) {
    errors.push(`${label}.segments 必须是 1..64 的整数，实际是 ${String(segments)}。`);
    return null;
  }
  return { width, segments };
}

function readPoints(v: unknown, errors: string[]): Vec2[] | null {
  if (!Array.isArray(v)) {
    errors.push('profile.points 缺失或不是数组。');
    return null;
  }
  const out: Vec2[] = [];
  for (let i = 0; i < v.length; i++) {
    const p = v[i];
    if (!Array.isArray(p) || p.length < 2 || typeof p[0] !== 'number' || typeof p[1] !== 'number') {
      errors.push(`profile.points[${i}] 必须是 [x, y] 数字对。`);
      continue;
    }
    out.push([p[0], p[1]]);
  }
  return out;
}

function readMesh(v: unknown, errors: string[]): MeshData | null {
  if (!isObject(v)) {
    errors.push('mesh 缺失。');
    return null;
  }
  const positions = v.positions;
  const indices = v.indices;
  const normals = v.normals;
  const parts = v.parts;
  if (!Array.isArray(positions) || positions.length === 0 || positions.length % 3 !== 0) {
    errors.push('mesh.positions 必须是非空且长度为 3 倍数的数字数组。');
    return null;
  }
  if (!Array.isArray(indices) || indices.length === 0 || indices.length % 3 !== 0) {
    errors.push('mesh.indices 必须是非空且长度为 3 倍数的整数数组。');
    return null;
  }
  if (!Array.isArray(normals) || normals.length !== positions.length) {
    errors.push('mesh.normals 长度必须与 mesh.positions 相同。');
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== indices.length / 3) {
    errors.push('mesh.parts 长度必须等于三角形数量。');
    return null;
  }
  return {
    positions: positions as number[],
    indices: indices as number[],
    normals: normals as number[],
    parts: parts as number[],
  };
}

const NUM_TOLERANCE = 1e-6;

/** Compare embedded and rebuilt meshes within a tolerance; returns a reason. */
export function compareMeshes(a: MeshData, b: MeshData): { equal: boolean; reason?: string } {
  if (a.indices.length !== b.indices.length) {
    return { equal: false, reason: `三角形数量不同（文件 ${a.indices.length / 3}，重建 ${b.indices.length / 3}）。` };
  }
  if (a.parts.length !== b.parts.length) return { equal: false, reason: 'parts 长度不同。' };
  for (let i = 0; i < a.positions.length; i++) {
    if (Math.abs(a.positions[i] - b.positions[i]) > NUM_TOLERANCE) {
      return {
        equal: false,
        reason: `顶点坐标在索引 ${Math.floor(i / 3)}（第 ${i % 3} 分量）不同：文件 ${a.positions[i]}，重建 ${b.positions[i]}。`,
      };
    }
  }
  for (let i = 0; i < a.parts.length; i++) {
    if (a.parts[i] !== b.parts[i]) {
      return { equal: false, reason: `第 ${i} 个三角形的面分类不同（文件 ${a.parts[i]}，重建 ${b.parts[i]}）。` };
    }
  }
  return { equal: true };
}

function readSmoothing(v: unknown, warnings: string[]): SmoothingSettings {
  const fallback: SmoothingSettings = { enabled: true, angleDeg: 35, lidChamfer: true, chamferWall: true, wallLid: false, averageCapCentre: false };
  if (!isObject(v)) {
    warnings.push('smoothing 缺失，使用默认平直组。');
    return fallback;
  }
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : fallback.enabled,
    angleDeg: typeof v.angleDeg === 'number' && Number.isFinite(v.angleDeg) ? v.angleDeg : fallback.angleDeg,
    lidChamfer: typeof v.lidChamfer === 'boolean' ? v.lidChamfer : fallback.lidChamfer,
    chamferWall: typeof v.chamferWall === 'boolean' ? v.chamferWall : fallback.chamferWall,
    wallLid: typeof v.wallLid === 'boolean' ? v.wallLid : fallback.wallLid,
    averageCapCentre: typeof v.averageCapCentre === 'boolean' ? v.averageCapCentre : fallback.averageCapCentre,
  };
}

/** Parse an exported payload, validate it, rebuild it and verify the mesh. */
export function importExportJson(text: string): ImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`不是合法 JSON：${(e as Error).message}`], warnings: [] };
  }
  if (!isObject(raw)) return { ok: false, errors: ['顶层必须是 JSON 对象。'], warnings: [] };
  if (raw.version !== 1) errors.push(`version 必须是 1，实际是 ${String(raw.version)}。`);
  if (!isObject(raw.profile)) {
    errors.push('profile 缺失。');
    return { ok: false, errors, warnings };
  }
  const points = readPoints(raw.profile.points, errors);
  const height = raw.profile.height;
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
    errors.push(`profile.height 必须是 > 0 的数字，实际是 ${String(height)}。`);
  }
  const upper = readEnd(raw.upper, 'upper（上盖）', errors);
  const lower = readEnd(raw.lower, 'lower（下盖）', errors);
  const mesh = readMesh(raw.mesh, errors);
  const smoothing = readSmoothing(raw.smoothing, warnings);
  if (errors.length || !points || !upper || !lower || !mesh || typeof height !== 'number') {
    return { ok: false, errors, warnings };
  }

  const validation = validateProfile(points, { upperWidth: upper.width, lowerWidth: lower.width });
  if (!validation.ok) {
    for (const issue of validation.errors) errors.push(`轮廓不可用：${issue.message}`);
    return { ok: false, errors, warnings };
  }
  if (!Number.isInteger(raw.selectedEdge ?? 0)) warnings.push('selectedEdge 不是整数，已重置为 0。');

  const poly = analyzePolygon(validation.points);
  const fit = computeFit(poly, height, upper, lower);
  if (JSON.stringify(fit) !== JSON.stringify(raw.fit ?? fit)) {
    warnings.push('文件里的 fit 与按当前配置重算的结果不同；以重算结果为准。');
  }
  const model = buildModel(poly, height, fit);
  const rebuilt = compareMeshes(mesh, model.mesh);
  if (!rebuilt.equal) {
    warnings.push(`文件中的网格与重建网格不一致：${rebuilt.reason} 导入后显示的是重建网格。`);
  }
  const counts = partTriangleCounts(model.mesh);
  if ((counts[PART_LABELS[PART.upperChamfer]] ?? 0) === 0 && upper.width > 0) {
    errors.push('重建结果没有上盖倒角三角形：上盖倒角几何丢失。');
  }
  if ((counts[PART_LABELS[PART.lowerChamfer]] ?? 0) === 0 && lower.width > 0) {
    errors.push('重建结果没有下盖倒角三角形：下盖倒角几何丢失。');
  }
  if ((counts[PART_LABELS[PART.upperCap]] ?? 0) === 0) errors.push('重建结果没有上盖面。');
  if ((counts[PART_LABELS[PART.lowerCap]] ?? 0) === 0) errors.push('重建结果没有下盖面。');

  const payload: ExportPayload = {
    version: 1,
    generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : '',
    unit: 'mm',
    profile: { points: validation.points, height },
    upper,
    lower,
    fit,
    smoothing,
    selectedEdge: Math.max(0, Math.floor(Number(raw.selectedEdge ?? 0))),
    partTriangles: partTriangleCounts(mesh),
    mesh,
  };

  return { ok: errors.length === 0, errors, warnings, payload, model, meshVerified: rebuilt.equal };
}

/** Fit summary that the UI can print; also used by the validator command. */
export function describeFit(fit: ChamferFit): string[] {
  const lines: string[] = [];
  const end = (label: string, e: ChamferFit['upper']) => {
    const clamped = e.clamped
      ? `请求 ${e.requested.toFixed(3)} → 实际 ${e.effective.toFixed(3)} mm（被收窄）`
      : `请求 ${e.requested.toFixed(3)} → 实际 ${e.effective.toFixed(3)} mm`;
    const why =
      e.clampedEdges.length > 0
        ? `，卡在边 ${e.clampedEdges.join(', ')}`
        : e.heightClamped
          ? '，卡在拉伸高度'
          : '';
    lines.push(`${label}: ${clamped}${why}；每边上限 ${e.clearanceLimit.toFixed(3)} mm`);
  };
  end('上盖', fit.upper);
  end('下盖', fit.lower);
  lines.push(`剩余直边高度 ${fit.wallBand.toFixed(3)} mm（总高 ${fit.bandLimit.toFixed(3)} mm）`);
  return lines;
}
