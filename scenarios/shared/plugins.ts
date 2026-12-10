/**
 * 六个场景共用的 Vite 插件工厂。
 * 每个插件都对应一种真实事故手法，且在各场景自己的 vite.config.ts 中显式启用，
 * 审计器的「配置根因」分析会直接引用这些配置行。
 */
import type { Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 场景 03 专用：构建后把产物 JS 中的 `//# sourceMappingURL=...` 注释从磁盘文件剥掉。
 * 注意：只剥脚本内引用，不删除 .map 文件 —— 随后由 HTTP 响应头继续隐式指向映射，
 * 精确复现「脚本无引用、响应头泄露映射」的事故形态。
 */
export function stripSourceMappingUrlComments(outDir: string): Plugin {
  return {
    name: 'med-lab:strip-sourcemap-comment',
    apply: 'build',
    writeBundle() {
      const assetsDir = path.join(outDir, 'assets');
      if (!fs.existsSync(assetsDir)) return;
      const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
      for (const file of jsFiles) {
        const full = path.join(assetsDir, file);
        const original = fs.readFileSync(full, 'utf8');
        const stripped = original.replace(/\/\/[#@]\s*sourceMappingURL=[^\r\n]*/g, '').replace(/\n{3,}/g, '\n\n');
        if (stripped !== original) {
          fs.writeFileSync(full, stripped);
        }
      }
    },
  };
}

/**
 * 场景 04 专用：模拟发版时把第三方遗留包 @med/legacy-widget 的整个 dist
 * （含 legacy-widget.js 与其 .js.map）残留拷入静态产物 assets/vendor/legacy-widget/。
 * 其 map.sources 已被 vendor 构建脚本改写为构建机绝对路径。
 */
export function copyLegacyDependencyResidual(repoRoot: string, outDir: string): Plugin {
  const vendorDist = path.join(repoRoot, 'packages', 'legacy-med-widget', 'dist');
  const targetDir = path.join(outDir, 'assets', 'vendor', 'legacy-widget');
  return {
    name: 'med-lab:copy-legacy-dependency-residual',
    apply: 'build',
    writeBundle() {
      if (!fs.existsSync(vendorDist)) {
        throw new Error(`[04-dep-residual] 缺少第三方遗留包产物 ${vendorDist}，请先运行 npm run build:vendor`);
      }
      fs.mkdirSync(targetDir, { recursive: true });
      fs.cpSync(vendorDist, targetDir, { recursive: true });
    },
  };
}

/** 构建结束后打印产物清单，便于人工对照 */
export function listBuildOutputs(outDir: string): Plugin {
  return {
    name: 'med-lab:list-outputs',
    apply: 'build',
    closeBundle() {
      const walk = (dir: string, prefix = ''): string[] => {
        if (!fs.existsSync(dir)) return [];
        const out: string[] = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) out.push(...walk(full, rel));
          else out.push(`${rel} (${fs.statSync(full).size}B)`);
        }
        return out;
      };
      const files = walk(outDir);
      // eslint-disable-next-line no-console
      console.log(`[med-lab] 产物清单 ${path.relative(process.cwd(), outDir)}:\n  ${files.join('\n  ')}`);
    },
  };
}
