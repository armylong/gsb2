#!/usr/bin/env node
/**
 * 违规审计闭环 CLI：
 *   npm run audit -- summary                 查看冲突族汇总
 *   npm run audit -- list [--doc /app/] [--category unsafe-eval] [--status open]
 *   npm run audit -- resolve <id> [--note "已确认是演练注入"]
 *   npm run audit -- reopen <id>
 *   npm run audit -- export [--format md|json] [--out file]
 *
 * 默认读取 .runtime/audit/events.jsonl；可用 AUDIT_DATA_DIR 覆盖。
 */

import fs from 'node:fs';
import path from 'node:path';
import { ReportStore } from '../server/report-store.js';
import { CATEGORY_LABELS, CATEGORY_ORDER, type ViolationCategory } from '../../shared/csp-policy.js';

function parseFlags(argv: string[]): { command: string; flags: Map<string, string | boolean>; positional: string[] } {
  const [command = 'summary', ...rest] = argv;
  const flags = new Map<string, string | boolean>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === undefined) continue;
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags.set(key, next);
        i += 1;
      } else {
        flags.set(key, true);
      }
    } else {
      positional.push(token);
    }
  }
  return { command, flags, positional };
}

function flagString(flags: Map<string, string | boolean>, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === 'string' ? v : undefined;
}

function main(): void {
  const { command, flags, positional } = parseFlags(process.argv.slice(2));
  const dataDir = process.env.AUDIT_DATA_DIR ?? path.join(process.cwd(), '.runtime', 'audit');
  const store = new ReportStore(dataDir);

  if (command === 'summary') {
    const s = store.summary();
    console.log(`审计数据目录: ${dataDir}`);
    console.log(`违规记录 ${s.total}（待处置 ${s.open} / 已处置 ${s.resolved}），演练探针 ${s.probeCount}`);
    console.log('');
    console.log('冲突族分布:');
    for (const cat of CATEGORY_ORDER) {
      const n = s.byCategory[cat] ?? 0;
      if (n > 0) console.log(`  ${CATEGORY_LABELS[cat].padEnd(28, ' ')} ${String(n).padStart(4)}  ${cat}`);
    }
    const others = Object.entries(s.byCategory).filter(([cat]) => !(CATEGORY_ORDER as string[]).includes(cat));
    for (const [cat, n] of others) console.log(`  ${cat.padEnd(28, ' ')} ${String(n).padStart(4)}`);
    console.log('');
    console.log('按文档:');
    for (const [doc, n] of Object.entries(s.byDoc)) console.log(`  ${doc.padEnd(24, ' ')} ${n}`);
    console.log('');
    console.log('按指令:');
    for (const [dir, n] of Object.entries(s.byDirective)) console.log(`  ${dir.padEnd(16, ' ')} ${n}`);
    return;
  }

  if (command === 'list') {
    const items = store.list({
      docContains: flagString(flags, 'doc'),
      category: flagString(flags, 'category') as ViolationCategory | undefined,
      status: (flagString(flags, 'status') as 'open' | 'resolved' | undefined) ?? undefined,
      limit: Number(flagString(flags, 'limit') ?? '100'),
    });
    if (items.length === 0) {
      console.log('没有匹配的审计记录。');
      return;
    }
    for (const r of items) {
      console.log(
        [
          r.id,
          r.at,
          `[${r.category}]`,
          r.docPath,
          r.blockedUri || r.effectiveDirective,
          r.status === 'resolved' ? '✓已处置' : '●待处置',
          r.scenarioLabel ? `场景=${r.scenarioLabel}` : '',
        ]
          .filter(Boolean)
          .join('  '),
      );
    }
    console.log('');
    console.log(`共 ${items.length} 条（用 resolve <id> 标记处置）`);
    return;
  }

  if (command === 'resolve' || command === 'reopen') {
    const id = positional[0];
    if (!id) {
      console.error('用法: npm run audit -- resolve <id> [--note "处置说明"]');
      process.exit(2);
    }
    const status = command === 'resolve' ? 'resolved' : 'open';
    const record = store.setStatus(id, status, flagString(flags, 'note'));
    if (!record) {
      console.error(`记录不存在: ${id}`);
      process.exit(1);
    }
    console.log(`已将 ${id} 标记为 ${status}（${record.category} @ ${record.docPath}）`);
    return;
  }

  if (command === 'export') {
    const format = flagString(flags, 'format') === 'json' ? 'json' : 'md';
    const out = flagString(flags, 'out');
    const content =
      format === 'json'
        ? JSON.stringify(store.list({ limit: 10000 }), null, 2)
        : store.exportMarkdown({
            docContains: flagString(flags, 'doc'),
            category: flagString(flags, 'category'),
            status: flagString(flags, 'status') as 'open' | 'resolved' | undefined,
          });
    if (out) {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      fs.writeFileSync(out, content, 'utf8');
      console.log(`已导出 ${format} 审计报告: ${out}`);
    } else {
      process.stdout.write(content + '\n');
    }
    return;
  }

  console.error(`未知命令: ${command}`);
  console.error('可用命令: summary | list | resolve <id> | reopen <id> | export [--format md|json] [--out file]');
  process.exit(2);
}

main();
