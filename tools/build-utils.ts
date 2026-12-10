/** 构建脚本共用的轻量文件工具（零依赖）。 */

import fs from 'node:fs';
import path from 'node:path';

export function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

export function listFilesRecursive(root: string, predicate: (file: string) => boolean = () => true): string[] {
  const out: string[] = [];
  if (!fs.existsSync(root)) return out;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && predicate(full)) out.push(full);
    }
  };
  walk(root);
  return out;
}

export function repoRootFromThisFile(importMetaUrl: string, levelsUp: number): string {
  const here = path.dirname(new URL(importMetaUrl).pathname);
  return path.resolve(here, ...Array.from({ length: levelsUp }, () => '..'));
}
