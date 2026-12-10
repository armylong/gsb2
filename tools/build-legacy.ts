/**
 * 「老旧问题构建」流水线。
 *
 * 老旧产物的问题点本身就是被复现对象，因此本构建不做任何"修复式"转译/压缩，
 * 只做：清理输出目录 → 原样汇编 legacy/src → 写入 build-manifest →
 * 校验六类冲突锚点齐全（缺失则构建失败，防止夹具退化）。
 *
 * 产物：dist/legacy/（由本地严格 CSP 服务以 /legacy/ 挂载）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyDirRecursive } from './build-utils.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// 编译产物位于 <repo>/build/node/tools/，回退三级到仓库根。
const REPO_ROOT = path.resolve(here, '../../..');
const SRC_DIR = path.join(REPO_ROOT, 'legacy', 'src');
const OUT_DIR = path.join(REPO_ROOT, 'dist', 'legacy');

interface ConflictAnchor {
  group: string;
  description: string;
  file: string;
  pattern: RegExp;
}

/** 六类冲突在老旧源码中的必备锚点（与检查器规则、E2E 断言口径一致）。 */
const CONFLICT_ANCHORS: ConflictAnchor[] = [
  { group: 'inline-script', description: 'HTML 内联 <script> 引导脚本', file: 'index.html', pattern: /<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?LEGACY_INLINE_BOOT/ },
  { group: 'inline-event', description: '内联事件属性 onclick=', file: 'index.html', pattern: /\bonclick\s*=\s*["']legacy(Query|Sort|Export|SwitchPage)/ },
  { group: 'inline-style', description: '<style> 内联样式块与 style 属性', file: 'index.html', pattern: /<style[\s\S]*?legacy-voucher|\bstyle\s*=\s*["'][^"']*(?:width|color|background)/ },
  { group: 'dangerous-eval', description: 'new Function / eval 动态求值模板', file: 'assets/legacy-engine.js', pattern: /new\s+Function\s*\(|\beval\s*\(/ },
  { group: 'unauthorized-script', description: '无授权动态脚本加载 + 跨域脚本标签', file: 'assets/legacy-engine.js', pattern: /createElement\(\s*["']script["']\s*\)[\s\S]{0,200}\.src\s*=/ },
  { group: 'unauthorized-connection', description: '违规外联 fetch / Image 信标 / sendBeacon', file: 'assets/legacy-engine.js', pattern: /(fetch\(\s*["']https?:|new\s+Image\(\)|sendBeacon\()/ },
  { group: 'unauthorized-resource', description: '静态产物中未授权跨源资源引用', file: 'index.html', pattern: /(?:src|href)\s*=\s*["']https?:\/\/(?!127\.0\.0\.1|localhost)/ },
];

function main(): void {
  if (!fs.existsSync(SRC_DIR)) {
    throw new Error(`老旧构建源目录不存在: ${SRC_DIR}`);
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  copyDirRecursive(SRC_DIR, OUT_DIR);

  const inventory = CONFLICT_ANCHORS.map((anchor) => {
    const file = path.join(SRC_DIR, anchor.file);
    const code = fs.readFileSync(file, 'utf8');
    const hit = anchor.pattern.test(code);
    if (!hit) {
      throw new Error(`[build:legacy] 冲突锚点缺失：${anchor.group} —— ${anchor.description}（${anchor.file}）`);
    }
    return { group: anchor.group, description: anchor.description, file: anchor.file, detected: true };
  });

  const files = listFiles(OUT_DIR);
  const manifest = {
    name: 'legacy-problem-build',
    builtAt: new Date().toISOString(),
    sourceDir: 'legacy/src',
    outputDir: 'dist/legacy',
    mode: 'unmodified-legacy-artifact',
    cspExpected: 'strict (no unsafe-inline / no unsafe-eval / self-only)',
    fileCount: files.length,
    files: files.map((f) => path.relative(OUT_DIR, f).split(path.sep).join('/')),
    conflictInventory: inventory,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log('[build:legacy] 老旧问题构建完成 → dist/legacy');
  for (const item of inventory) {
    console.log(`  ✓ 冲突锚点 ${item.group.padEnd(26)} ${item.file} — ${item.description}`);
  }
  console.log(`[build:legacy] 共汇编 ${files.length} 个文件；该产物预期被合规检查器判为不通过、在严格 CSP 下稳定上报全部冲突族。`);
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(root);
  return out;
}

main();
