/**
 * 场景 06 合规版构建后的映射隔离（postbuild）：
 *  1) 递归把 dist/scenarios/06-compliant 下所有 *.map 移动到 internal-maps/06-compliant/；
 *  2) 生成 manifest.json，记录每个映射对应的浏览器产物、sources、sourcesContent 数量；
 *  3) 强校验发布目录中不再存在任何 .map，且 JS 中没有 sourceMappingURL 引用；
 *  4) 在内部映射目录写 README，强调“离线单独保管、禁止部署到公开目录”。
 * 可独立运行：tsx tools/finalize-internal-maps.ts [scenarioId]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getScenario } from '../scenarios/registry';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface FinalizeResult {
  scenarioId: string;
  distDir: string;
  internalMapDir: string;
  moved: Array<{ mapFile: string; servedAsset: string; sources: string[]; hasSourcesContent: boolean }>;
  distMapRemaining: string[];
  referenceCommentsRemaining: string[];
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

export function finalizeCompliantMaps(scenarioId = '06-compliant'): FinalizeResult {
  const meta = getScenario(scenarioId);
  const distDir = path.join(repoRoot, meta.distDir);
  const internalMapDir = path.join(repoRoot, meta.internalMapDir ?? 'internal-maps/06-compliant');
  fs.mkdirSync(internalMapDir, { recursive: true });

  if (!fs.existsSync(distDir)) {
    throw new Error(`合规版产物目录不存在: ${distDir}，请先执行 vite build`);
  }

  // 清理上一次构建归档的旧哈希映射（manifest 随后重写），避免内部目录堆积过期 map
  for (const stale of fs.readdirSync(internalMapDir).filter((f) => f.endsWith('.map'))) {
    fs.rmSync(path.join(internalMapDir, stale), { force: true });
  }

  const mapFiles = walkFiles(distDir).filter((f) => f.endsWith('.map'));
  const moved: FinalizeResult['moved'] = [];

  for (const mapAbs of mapFiles) {
    const mapBase = path.basename(mapAbs); // 形如 index-Dk3..js.map
    const mapJson = JSON.parse(fs.readFileSync(mapAbs, 'utf8')) as {
      sources?: string[];
      sourcesContent?: unknown[];
    };
    // 目标文件名保持唯一哈希名；若重名则加前缀目录
    const relToDist = path.relative(distDir, mapAbs);
    const targetName = relToDist.split(path.sep).join('__').replace(/^assets__/, '');
    const targetAbs = path.join(internalMapDir, targetName);
    fs.renameSync(mapAbs, targetAbs);

    // 映射对应的浏览器 JS 产物：去掉末尾 .map
    const servedAsset = `assets/${mapBase.slice(0, -'.map'.length)}`;
    moved.push({
      mapFile: targetName,
      servedAsset,
      sources: mapJson.sources ?? [],
      hasSourcesContent: Array.isArray(mapJson.sourcesContent) && mapJson.sourcesContent.some((c) => typeof c === 'string'),
    });
  }

  // 强校验：dist 中不得残留 map
  const distMapRemaining = walkFiles(distDir).filter((f) => f.endsWith('.map')).map((f) => path.relative(repoRoot, f));

  // 强校验：所有 JS 不得出现 sourceMappingURL
  const referenceCommentsRemaining: string[] = [];
  for (const file of walkFiles(distDir)) {
    if (!/\.(js|mjs|css)$/.test(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (/\/\/[#@]\s*sourceMappingURL=/.test(text)) {
      referenceCommentsRemaining.push(path.relative(repoRoot, file));
    }
  }

  const manifest = {
    scenarioId,
    generatedAt: new Date().toISOString(),
    handling: '内部离线保管：仅供离线堆栈还原（tools/restore-stack.ts / verify-compliant.ts），严禁放入 dist 或任何公开静态目录',
    maps: moved,
  };
  fs.writeFileSync(path.join(internalMapDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  fs.writeFileSync(
    path.join(internalMapDir, 'README.md'),
    [
      '# 合规版内部 Source Map（绝密 · 离线保管）',
      '',
      '本目录由 `tools/finalize-internal-maps.ts` 在场景 06 构建后自动生成，包含与线上压缩产物',
      '严格对应的 source map。它们**不属于发布产物**：',
      '',
      '- `dist/scenarios/06-compliant/` 中已无任何 `.map`，JS 中也无 `sourceMappingURL` 引用；',
      '- 本目录不得部署到 Web 服务器、不得提交到公开仓库、不得随前端包分发；',
      '- 仅用于售后排障：把浏览器捕获的压缩堆栈交给 `npm run restore -- --stack <文件>`，',
      '  或运行 `npm run verify:stack` 做端到端 100% 还原校验；',
      '- 访问控制建议：仅售后诊断团队与 CI 内部制品库可读取，保留访问审计。',
      '',
      `生成时间：${manifest.generatedAt}`,
      '',
    ].join('\n'),
  );

  const result: FinalizeResult = { scenarioId, distDir: meta.distDir, internalMapDir: meta.internalMapDir!, moved, distMapRemaining, referenceCommentsRemaining };

  if (distMapRemaining.length > 0 || referenceCommentsRemaining.length > 0) {
    throw new Error(
      `合规隔离校验失败：残留 map=${distMapRemaining.join(', ')}；残留引用=${referenceCommentsRemaining.join(', ')}`,
    );
  }
  return result;
}

function main(): void {
  const scenarioId = process.argv[2] ?? '06-compliant';
  const result = finalizeCompliantMaps(scenarioId);
  // eslint-disable-next-line no-console
  console.log(`[finalize] ${scenarioId} 已隔离 ${result.moved.length} 个映射到 ${result.internalMapDir}`);
  for (const m of result.moved) {
    // eslint-disable-next-line no-console
    console.log(`  - ${m.mapFile} -> ${m.servedAsset} (sources=${m.sources.length}, sourcesContent=${m.hasSourcesContent})`);
  }
}

// 仅作为脚本直接运行时执行 main（被 build-all 导入时不执行）
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
