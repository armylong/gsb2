#!/usr/bin/env node
/**
 * 场景产物本地静态服务器 CLI（审计/人工对照用，纯离线）：
 *   tsx tools/serve-dist.ts --scenario 06-compliant                 # 用注册表默认端口/ profile
 *   tsx tools/serve-dist.ts --dist dist/scenarios/03-header-map \
 *        --port 4103 --profile source-map-header --scenario 03-header-map
 *
 * profile:
 *   static              普通静态托管（map 可访问）
 *   source-map-header   对 JS 响应附加 SourceMap / X-SourceMap 头（场景 03）
 *   strict              安全响应头且不提供映射声明（场景 06；map 已隔离）
 */
import { getScenario, type ServerProfile } from '../scenarios/registry';
import { startDistServer } from '../audit/engine/local-server';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv: string[]): {
  scenario?: string;
  dist?: string;
  port?: number;
  profile?: ServerProfile;
} {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const portRaw = get('--port');
  const profileRaw = get('--profile') as ServerProfile | undefined;
  if (profileRaw && !['static', 'source-map-header', 'strict'].includes(profileRaw)) {
    throw new Error(`--profile 必须是 static | source-map-header | strict，收到 ${profileRaw}`);
  }
  return {
    scenario: get('--scenario'),
    dist: get('--dist'),
    port: portRaw ? Number(portRaw) : undefined,
    profile: profileRaw,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const meta = args.scenario ? getScenario(args.scenario) : undefined;
  const distDir = args.dist ?? (meta ? path.join(repoRoot, meta.distDir) : undefined);
  if (!distDir) {
    throw new Error('请通过 --scenario <id> 或 --dist <目录> 指定要托管的产物');
  }
  const port = args.port ?? meta?.port ?? 4173;
  const profile = args.profile ?? meta?.serverProfile ?? 'static';
  const scenarioId = meta?.id;

  const server = await startDistServer({ distDir, port, profile, scenarioId, quiet: false });
  // eslint-disable-next-line no-console
  console.log(`\n[serve] 场景 ${scenarioId ?? '(custom)'} · profile=${profile}`);
  // eslint-disable-next-line no-console
  console.log(`[serve] 目录 ${path.relative(repoRoot, distDir)}`);
  // eslint-disable-next-line no-console
  console.log(`[serve] 地址 ${server.url}  (Ctrl+C 停止)\n`);

  const shutdown = async (): Promise<void> => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[serve-dist] 启动失败:', err.message);
  process.exit(1);
});
