/**
 * 引擎规则烟雾测试：不依赖 DOM，直接用 node 跑。
 * 运行：npx tsx scripts/smoke.ts
 */
import { AnnouncerEngine } from '../src/announcer/AnnouncerEngine';
import type { LogEntry, StatusMessage } from '../src/announcer/types';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${name} ${detail}`);
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function msg(partial: Partial<StatusMessage> & Pick<StatusMessage, 'text' | 'kind'>): StatusMessage {
  return {
    operationId: partial.operationId ?? 'op',
    operationLabel: partial.operationLabel ?? '测试操作',
    scope: partial.scope ?? 'main',
    terminal: partial.terminal,
    ...partial,
  } as StatusMessage;
}

async function main() {
  console.log('1. 同批普通消息合并，急错误独立立即播报');
  {
    const engine = new AnnouncerEngine();
    const announcements: string[] = [];
    const logs: LogEntry[] = [];
    engine.subscribe((e) => {
      if (e.type === 'announcement') announcements.push(`${e.announcement.region}:${e.announcement.text}`);
      if (e.type === 'log') logs.push(e.entry);
    });
    engine.ingest(msg({ kind: 'info', text: '提示一' }));
    engine.ingest(msg({ kind: 'info', text: '提示二' }));
    engine.ingest(msg({ kind: 'error', text: '急错误', operationId: 'e1' }));
    await flush();

    check('polite 合并为一次播报', announcements.filter((a) => a.startsWith('polite')).length === 1);
    check('合并文本包含两句', announcements.some((a) => a === 'polite:提示一；提示二'));
    check('错误走 assertive 独立播报', announcements.some((a) => a === 'assertive:急错误'));
    check('记录里两条普通消息标记 merged', logs.filter((l) => l.disposition === 'merged').length === 2);
  }

  console.log('2. 同操作重复进度去重');
  {
    const engine = new AnnouncerEngine();
    const logs: LogEntry[] = [];
    const politeCount = { n: 0 };
    engine.subscribe((e) => {
      if (e.type === 'announcement' && e.announcement.region === 'polite') politeCount.n += 1;
      if (e.type === 'log') logs.push(e.entry);
    });
    engine.ingest(msg({ kind: 'progress', text: '40%', operationId: 'r1' }));
    await flush();
    engine.ingest(msg({ kind: 'progress', text: '40%', operationId: 'r1' }));
    await flush();
    check('只有一次 polite 播报', politeCount.n === 1, `实际 ${politeCount.n}`);
    check('第二条标记 deduped', logs.some((l) => l.disposition === 'deduped'));
  }

  console.log('3. 终结后旧进度过期丢弃，失败也终结');
  {
    const engine = new AnnouncerEngine();
    const logs: LogEntry[] = [];
    engine.subscribe((e) => {
      if (e.type === 'log') logs.push(e.entry);
    });
    engine.ingest(msg({ kind: 'progress', text: '100% 完成', operationId: 'r2', terminal: true }));
    await flush();
    engine.ingest(msg({ kind: 'progress', text: '60%', operationId: 'r2' }));
    await flush();
    engine.ingest(msg({ kind: 'error', text: '失败', operationId: 'r3', terminal: true }));
    await flush();
    engine.ingest(msg({ kind: 'progress', text: '30%', operationId: 'r3' }));
    await flush();
    check('完成后旧进度标记 stale', logs.some((l) => l.operationId === 'r2' && l.disposition === 'stale'));
    check('失败后旧进度也标记 stale', logs.some((l) => l.operationId === 'r3' && l.disposition === 'stale'));
  }

  console.log('4. 同一句提示在不同操作里各自收到');
  {
    const engine = new AnnouncerEngine();
    const texts: string[] = [];
    engine.subscribe((e) => {
      if (e.type === 'announcement') texts.push(e.announcement.text);
    });
    engine.ingest(msg({ kind: 'progress', text: '读取完成', operationId: 'a', terminal: true }));
    await flush();
    engine.ingest(msg({ kind: 'progress', text: '读取完成', operationId: 'b', terminal: true }));
    await flush();
    check('两次相同文本都被播报', texts.filter((t) => t === '读取完成').length === 2);
  }

  console.log('5. 作用域暂缓：面板开时主消息不播，关闭后补播');
  {
    const engine = new AnnouncerEngine();
    const logs: LogEntry[] = [];
    const regions: string[] = [];
    engine.subscribe((e) => {
      if (e.type === 'log') logs.push(e.entry);
      if (e.type === 'announcement') regions.push(e.announcement.region);
    });
    engine.setScope('panel');
    engine.ingest(msg({ kind: 'info', text: '主页面消息', scope: 'main', operationId: 'm1' }));
    engine.ingest(msg({ kind: 'info', text: '面板消息', scope: 'panel', operationId: 'p1' }));
    await flush();
    check('面板打开期间主消息 deferred', logs.some((l) => l.disposition === 'deferred' && l.operationId === 'm1'));
    check('面板消息正常播报', regions.length === 1);
    engine.setScope('main');
    await flush();
    check('关闭面板后主消息补播', regions.length === 2);
    check('补播记录带重新处理说明', logs.some((l) => l.operationId === 'm1' && l.note.includes('界面切换')));
  }

  console.log('6. 暂缓期间操作终结，重处理时旧进度仍被丢弃');
  {
    const engine = new AnnouncerEngine();
    const logs: LogEntry[] = [];
    engine.subscribe((e) => {
      if (e.type === 'log') logs.push(e.entry);
    });
    engine.setScope('panel');
    engine.ingest(msg({ kind: 'progress', text: '60%', scope: 'main', operationId: 'x1' }));
    engine.ingest(msg({ kind: 'progress', text: '100% 完成', scope: 'main', operationId: 'x1', terminal: true }));
    await flush();
    engine.setScope('main');
    await flush();
    check('终结消息播报、旧进度过期', logs.some((l) => l.disposition === 'stale' && l.operationId === 'x1'));
  }

  console.log('');
  if (failures > 0) {
    console.error(`${failures} 项失败`);
    process.exit(1);
  }
  console.log('全部通过');
}

main();
