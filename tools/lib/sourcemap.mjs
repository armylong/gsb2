/**
 * 极简 Source Map v3 解析 + 位置映射（只覆盖本项目构建产物用到的 VLQ 子集）。
 * 用于把 CDP initiator 调用栈里压缩后文件的行列映射回 src/site 下的原始模块。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_MAP = new Map([...B64].map((c, i) => [c, i]));

function decodeVlqSegment(str, pos) {
  let result = 0;
  let shift = 0;
  let digit;
  do {
    digit = B64_MAP.get(str[pos++]);
    if (digit == null) throw new Error('bad VLQ char at ' + pos);
    result |= (digit & 0x1f) << shift;
    shift += 5;
  } while (digit & 0x20);
  const sign = result & 1;
  result >>= 1;
  return { value: sign ? -result : result, pos };
}

/** 解析 mappings 为按行组织的段数组（惰性、一次性） */
export function parseMappings(mappings) {
  const lines = [];
  let sourceIndex = 0;
  let sourceLine = 0;
  let sourceCol = 0;
  let nameIndex = 0;

  const rawLines = mappings.split(';');
  for (let genLine = 0; genLine < rawLines.length; genLine++) {
    const line = [];
    let genCol = 0;
    const segments = rawLines[genLine].split(',');
    for (const seg of segments) {
      if (!seg) continue;
      let pos = 0;
      const decoded = [];
      while (pos < seg.length) {
        const r = decodeVlqSegment(seg, pos);
        decoded.push(r.value);
        pos = r.pos;
      }
      // decoded: [genColDelta, (sourceIdxDelta, sourceLineDelta, sourceColDelta, nameIdxDelta)?]
      genCol += decoded[0];
      const point = { genCol };
      if (decoded.length >= 4) {
        sourceIndex += decoded[1];
        sourceLine += decoded[2];
        sourceCol += decoded[3];
        point.sourceIndex = sourceIndex;
        point.sourceLine = sourceLine; // 0-based
        point.sourceCol = sourceCol;
        if (decoded.length >= 5) {
          nameIndex += decoded[4];
          point.nameIndex = nameIndex;
        }
      }
      line.push(point);
    }
    lines.push(line);
  }
  return lines;
}

export class SourceMapIndex {
  constructor(mapJson, mapPath) {
    this.map = mapJson;
    this.mapPath = mapPath;
    this.lines = parseMappings(mapJson.mappings || '');
  }

  static async load(mapPath) {
    const json = JSON.parse(await readFile(mapPath, 'utf8'));
    return new SourceMapIndex(json, mapPath);
  }

  /** 把生成位置（0-based 行列）映射回原始位置；找不到返回 null */
  mapPosition(genLine0, genCol0) {
    const line = this.lines[genLine0];
    if (!line || !line.length) return null;
    let best = null;
    for (const seg of line) {
      if (seg.genCol <= genCol0) best = seg;
      else break;
    }
    if (!best || best.sourceIndex == null) return null;
    const sources = this.map.sources || [];
    const names = this.map.names || [];
    let source = sources[best.sourceIndex] || null;
    // sources 可能是相对 map 文件的路径
    if (source && !source.startsWith('/') && this.mapPath) {
      source = path.resolve(path.dirname(this.mapPath), source);
    }
    return {
      source,
      line: (best.sourceLine || 0) + 1,
      column: best.sourceCol || 0,
      name: best.nameIndex != null ? names[best.nameIndex] : null
    };
  }
}
