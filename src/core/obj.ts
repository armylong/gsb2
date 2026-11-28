import type { LatheMeshData } from './types';

/**
 * 导出 Wavefront OBJ（含 v / vn / f）。
 * OBJ 索引从 1 开始，且位置与法线共用同一索引——本项目位置与法线一一对应。
 */
export function exportOBJ(mesh: LatheMeshData, name = 'lathe'): string {
  const lines: string[] = [];
  lines.push(`# lathe-profile-studio export`);
  lines.push(`# vertices: ${mesh.vertexCount}  faces: ${mesh.faceCount}  partial: ${mesh.partial}`);
  lines.push(`o ${name}`);

  for (let i = 0; i < mesh.positions.length; i += 3) {
    lines.push(
      `v ${fmt(mesh.positions[i])} ${fmt(mesh.positions[i + 1])} ${fmt(
        mesh.positions[i + 2],
      )}`,
    );
  }
  for (let i = 0; i < mesh.normals.length; i += 3) {
    lines.push(
      `vn ${fmt(mesh.normals[i])} ${fmt(mesh.normals[i + 1])} ${fmt(
        mesh.normals[i + 2],
      )}`,
    );
  }

  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i] + 1;
    const b = mesh.indices[i + 1] + 1;
    const c = mesh.indices[i + 2] + 1;
    lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
  }

  return lines.join('\n') + '\n';
}

function fmt(v: number): string {
  // 去掉 -0 与无意义的长小数尾巴，文件更短。
  if (Math.abs(v) < 1e-10) v = 0;
  return Number(v.toFixed(6)).toString();
}
