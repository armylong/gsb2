/**
 * 配置根因分析：读取各场景真实的 vite.config.ts 与生成的 .env，
 * 定位到具体行，给出“哪项配置导致了泄漏”以及修复建议。
 * 同时识别合规版的控制措施（hidden + 映射隔离 + 严格响应头）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RootCause } from '../types';
import type { ScenarioMeta } from '../../scenarios/registry';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function repoRelative(abs: string): string {
  return path.relative(repoRoot, abs).split(path.sep).join('/');
}

function readLines(relPath: string): string[] {
  const abs = path.join(repoRoot, relPath);
  if (!fs.existsSync(abs)) return [];
  return fs.readFileSync(abs, 'utf8').split(/\r?\n/);
}

function lineOf(lines: string[], predicate: (line: string) => boolean): number | undefined {
  const idx = lines.findIndex(predicate);
  return idx >= 0 ? idx + 1 : undefined;
}

function maskEnvValue(value: string): string {
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 5)}••••${value.slice(-3)}`;
}

export interface RootCauseAnalysis {
  risks: RootCause[];
  controls: RootCause[];
  /** .env 中密钥变量名 -> 行号/脱敏值（供发现项关联） */
  envSecrets: Array<{ key: string; value: string; line: number; file: string }>;
}

export function analyzeRootCauses(meta: ScenarioMeta): RootCauseAnalysis {
  const risks: RootCause[] = [];
  const controls: RootCause[] = [];
  const envSecrets: RootCauseAnalysis['envSecrets'] = [];

  const configRel = meta.configPath;
  const configLines = readLines(configRel);

  // 1) build.sourcemap 取值
  const smLine = lineOf(configLines, (l) => /sourcemap\s*:/.test(l));
  if (smLine) {
    const text = configLines[smLine - 1];
    const inline = /sourcemap\s*:\s*['"]inline['"]/.test(text);
    const hidden = /sourcemap\s*:\s*['"]hidden['"]/.test(text);
    const enabled = /sourcemap\s*:\s*true\b/.test(text);
    if (inline) {
      risks.push({
        id: `rc-sourcemap-inline-${meta.id}`,
        kind: 'vite.build.sourcemap=inline',
        file: configRel,
        line: smLine,
        snippet: text.trim(),
        description: 'build.sourcemap 设为 "inline"，Vite 将完整 source map（含 sourcesContent）以 base64 data URI 内联进每个 JS，解码即得全部 TS 源码。',
        recommendation: '改为 sourcemap: "hidden" 或 false；生产映射构建后移出发布目录、离线保管。',
        level: 'risk',
      });
    } else if (enabled) {
      risks.push({
        id: `rc-sourcemap-true-${meta.id}`,
        kind: 'vite.build.sourcemap=true',
        file: configRel,
        line: smLine,
        snippet: text.trim(),
        description: 'build.sourcemap 设为 true，Vite/Rollup 在 assets/ 输出 *.js.map 并在 JS 末尾写入 sourceMappingURL 公开引用；dist 被整体发布后映射可被任意下载。',
        recommendation: '生产使用 "hidden"（生成 map 但不写引用），postbuild 将 .map 移到内部制品目录；或直接关闭。',
        level: 'risk',
      });
    } else if (hidden) {
      controls.push({
        id: `rc-sourcemap-hidden-${meta.id}`,
        kind: 'vite.build.sourcemap=hidden',
        file: configRel,
        line: smLine,
        snippet: text.trim(),
        description: 'sourcemap: "hidden" 仍生成高质量映射供内部排障，但不会在浏览器产物中写入任何 sourceMappingURL 引用。',
        recommendation: '保持该配置，并配套构建后映射隔离流程。',
        level: 'control',
      });
    }
  }

  // 2) 剥除引用注释的插件（场景 03）
  const stripLine = lineOf(configLines, (l) => /stripSourceMappingUrlComments\s*\(/.test(l) && !/function|export/.test(l));
  if (stripLine) {
    risks.push({
      id: `rc-strip-comment-${meta.id}`,
      kind: 'vite.plugin.strip-sourcemap-comment',
      file: configRel,
      line: stripLine,
      snippet: configLines[stripLine - 1].trim(),
      description: '自定义插件在 writeBundle 阶段删除 JS 内的 sourceMappingURL 注释，制造“脚本无映射引用”的假象，但 .map 文件仍在发布目录，且服务器响应头继续指向它。',
      recommendation: '不要试图通过删注释掩盖映射；应从发布目录移除 .map 并关闭响应头映射声明。',
      level: 'risk',
    });
  }

  // 3) 拷贝第三方依赖残留（场景 04）
  const copyLine = lineOf(configLines, (l) => /copyLegacyDependencyResidual\s*\(/.test(l) && !/function|export/.test(l));
  if (copyLine) {
    risks.push({
      id: `rc-copy-vendor-${meta.id}`,
      kind: 'vite.plugin.copy-dependency-residual',
      file: configRel,
      line: copyLine,
      snippet: configLines[copyLine - 1].trim(),
      description: '构建插件把 packages/legacy-med-widget/dist（含 legacy-widget.js.map）整体拷入 dist/assets/vendor，模拟发版时残留第三方依赖源码映射。',
      recommendation: '发布前清理依赖包中的 *.map；只打包运行时所需文件；对必须保留的映射走内部收集流程。',
      level: 'risk',
    });
    const vendorBuildRel = 'packages/legacy-med-widget/scripts/build.mjs';
    const vendorLines = readLines(vendorBuildRel);
    const absRewriteLine = lineOf(vendorLines, (l) => /map\.sources\s*=/.test(l));
    risks.push({
      id: `rc-vendor-abs-paths-${meta.id}`,
      kind: 'dependency.map.absolute-sources',
      file: vendorBuildRel,
      line: absRewriteLine,
      snippet: absRewriteLine ? vendorLines[absRewriteLine - 1].trim() : undefined,
      description: '遗留依赖的构建脚本把 map.sources 改写为构建机绝对路径（/Users/.../src/widget.ts），残留映射随之泄漏本机用户名与工程目录。',
      recommendation: '依赖构建使用相对 sourceRoot 或 CI 容器固定路径；发布前剥离/重写 map sources。',
      level: 'risk',
    });
  }

  // 4) .env 中的 VITE_ 敏感变量
  const envRel = path.join(meta.dir, '.env');
  const envLines = readLines(envRel);
  envLines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eq = trimmed.indexOf('=');
    if (eq < 0) return;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!/^(VITE_)?[A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD|ACCESS[_-]?KEY)[A-Z0-9_]*$/.test(key)) return;
    if (!value || /^(<|xxx|placeholder|your-)/i.test(value)) return;
    envSecrets.push({ key, value, line: idx + 1, file: envRel });
    risks.push({
      id: `rc-env-secret-${meta.id}-${key}`,
      kind: 'env.vite-exposed-secret',
      file: envRel,
      line: idx + 1,
      snippet: `${key}=${maskEnvValue(value)}`,
      description: `变量 ${key} 带 VITE_ 前缀，Vite 会在构建期把 import.meta.env.${key} 静态替换为明文字面量并打进客户端 JS；任何访问者都能从静态包提取该密钥。`,
      recommendation: '密钥不得放在 VITE_ 客户端环境变量中；改为服务端保管、后端代理调用或短时令牌；立即轮换该泄漏凭据；用 .env.example 管理非密配置。',
      level: 'risk',
    });
  });

  // 5) 服务器响应头 profile（场景 03 的隐式指向）
  if (meta.serverProfile === 'source-map-header') {
    const serverRel = 'audit/engine/local-server.ts';
    const serverLines = readLines(serverRel);
    const headerLine = lineOf(serverLines, (l) => /setHeader\(['"]SourceMap['"]/.test(l));
    risks.push({
      id: `rc-server-header-${meta.id}`,
      kind: 'server.sourcemap-response-header',
      file: serverRel,
      line: headerLine,
      snippet: headerLine ? serverLines[headerLine - 1].trim() : undefined,
      description: '巡检/静态服务器对 .js 响应下发 SourceMap 与 X-SourceMap 头，显式告知浏览器映射地址；真实流量审计可直接捕获并拉取。',
      recommendation: '生产服务器/CDN 移除 SourceMap/X-SourceMap 响应头，并对 .map 请求返回 404/403。',
      level: 'risk',
    });
  }

  // 6) 合规控制措施（场景 06）
  if (meta.serverProfile === 'strict') {
    const serverRel = 'audit/engine/local-server.ts';
    const serverLines = readLines(serverRel);
    const cspLine = lineOf(serverLines, (l) => /Content-Security-Policy/.test(l));
    controls.push({
      id: `rc-strict-headers-${meta.id}`,
      kind: 'server.strict-security-headers',
      file: serverRel,
      line: cspLine,
      snippet: cspLine ? serverLines[cspLine - 1].trim() : undefined,
      description: 'strict 服务器下发 CSP、X-Content-Type-Options、X-Frame-Options、Referrer-Policy，且不设置任何 SourceMap 头；map 已移走，.map 请求 404。',
      recommendation: '生产静态服务沿用该安全头基线。',
      level: 'control',
    });
    const finalizeRel = 'tools/finalize-internal-maps.ts';
    const finalizeLines = readLines(finalizeRel);
    const moveLine = lineOf(finalizeLines, (l) => /fs\.renameSync\(mapAbs, targetAbs\)/.test(l));
    controls.push({
      id: `rc-map-isolation-${meta.id}`,
      kind: 'postbuild.map-offline-isolation',
      file: finalizeRel,
      line: moveLine,
      snippet: moveLine ? finalizeLines[moveLine - 1].trim() : undefined,
      description: 'postbuild 把 dist 内全部 *.map 移动到 internal-maps/06-compliant 并生成 manifest，同时强校验 dist 无 map、JS 无映射引用。',
      recommendation: '内部映射纳入受控制品库与访问审计，仅用于离线堆栈还原。',
      level: 'control',
    });
  }

  return { risks, controls, envSecrets };
}
