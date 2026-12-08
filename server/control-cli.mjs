#!/usr/bin/env node
/**
 * 实验室控制命令行:
 *   node server/control-cli.mjs reset
 *   node server/control-cli.mjs publish <station|legacy> <v1|v2>
 *   node server/control-cli.mjs net <on|off>
 *   node server/control-cli.mjs trace [limit]
 * 环境变量 LAB_PORT 可改端口（默认 8787）。
 */
const PORT = Number(process.env.LAB_PORT || 8787);
const BASE = `http://127.0.0.1:${PORT}`;

async function call(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`控制失败 ${res.status}: ${text}`);
    process.exitCode = 1;
    return null;
  }
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return json;
}

async function trace(limit) {
  const res = await fetch(`${BASE}/api/trace?limit=${Number(limit) || 40}`);
  const data = await res.json();
  for (const r of data.records) {
    const time = new Date(r.t).toLocaleTimeString('zh-CN', { hour12: false });
    if (r.kind === 'control') {
      console.log(`${time}  [CONTROL] ${r.action} ${JSON.stringify({ ...r, id: undefined, kind: undefined, t: undefined }).replace(/[{}"]/g, '')}`);
    } else {
      console.log(`${time}  #${String(r.id).padStart(4, ' ')} ${String(r.status).padEnd(3)} ${r.method.padEnd(4)} ${r.path}  ${r.ms ?? ''}ms${r.note ? `  (${r.note})` : ''}`);
    }
  }
}

const [cmd, arg1, arg2] = process.argv.slice(2);

switch (cmd) {
  case 'reset': {
    const r = await call('/control/reset');
    if (r) console.log('已重置:', JSON.stringify(r.state));
    break;
  }
  case 'publish': {
    if (!arg1 || !arg2) {
      console.error('用法: control-cli.mjs publish <station|legacy> <v1|v2>');
      process.exit(2);
    }
    const r = await call('/control/publish', { channel: arg1, version: arg2 });
    if (r) console.log(`发布切换完成: ${arg1} -> ${arg2}；当前状态`, JSON.stringify(r.state));
    break;
  }
  case 'net': {
    if (!arg1 || !['on', 'off'].includes(arg1)) {
      console.error('用法: control-cli.mjs net <on|off>');
      process.exit(2);
    }
    const r = await call('/control/net', { online: arg1 === 'on' });
    if (r) console.log(`网络模拟: ${r.state.network}`);
    break;
  }
  case 'trace': {
    await trace(arg1);
    break;
  }
  case 'state': {
    const res = await fetch(`${BASE}/api/state`);
    console.log(JSON.stringify(await res.json(), null, 2));
    break;
  }
  default:
    console.error('未知命令。可用: reset | publish <channel> <version> | net <on|off> | trace [n] | state');
    process.exit(2);
}
