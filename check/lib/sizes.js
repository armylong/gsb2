// 通用工具：gzip 压缩大小、尺寸格式化
import { gzipSync } from 'node:zlib';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// 与 Node http 静态服务器默认 gzip 级别保持一致，两个引擎才可比
const GZIP_LEVEL = 6;

export function gzipSize(buf) {
  return gzipSync(buf, { level: GZIP_LEVEL }).length;
}

export function fmt(bytes) {
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${bytes} B`;
}

// 扫描 dist 下所有文件，返回 { 相对 posix 路径: { raw, gzip, absolute } }
export function buildSizeTable(distDir) {
  const table = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) {
        walk(abs);
        continue;
      }
      const buf = readFileSync(abs);
      const rel = relative(distDir, abs).split(sep).join('/');
      table[rel] = { raw: buf.length, gzip: gzipSize(buf), absolute: abs };
    }
  };
  walk(distDir);
  return table;
}

// 只有这些文本类型按 gzip 传输；图片/字体等浏览器也支持 gzip 但通常不压，
// 本样例里它们体积小，统一策略：js/css/html/svg/json 用 gzip，其余按原始大小
const GZIP_EXT = new Set(['.js', '.css', '.html', '.svg', '.json']);
export function transferSize(rel, sizeEntry) {
  const ext = rel.slice(rel.lastIndexOf('.'));
  return GZIP_EXT.has(ext) ? sizeEntry.gzip : sizeEntry.raw;
}
