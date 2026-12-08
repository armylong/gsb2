#!/usr/bin/env node
/**
 * 本机重放工具：不启动浏览器，只用 HTTP 复现路由与网速/故障状态，
 * 并给出可直接粘贴到浏览器的 URL。
 *
 *   node tools/replay.mjs                    # 列出所有可重放入口
 *   node tools/replay.mjs --net slow         # 切慢网
 *   node tools/replay.mjs --fault calibration-data
 *   node tools/replay.mjs --clear            # 清故障
 *   node tools/replay.mjs --reset            # 恢复快速网 + 清故障
 *   node tools/replay.mjs --probe            # 实测三册单请求耗时
 */
const BASE = process.env.BASE_URL || 'http://127.0.0.1:48999';

const shortFaults = {
  'calibration-data': '/docs/calibration/data.json',
  'install-data': '/docs/install/data.json',
  'maintenance-data': '/docs/maintenance/data.json',
  'install-svg': '/docs/install/assets/rig-layout.svg',
};

function parseArgs(argv) {
  const opts = { net: null, fault: null, clear: false, reset: false, probe: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--net') opts.net = argv[++i];
    else if (a === '--fault') opts.fault = argv[++i];
    else if (a === '--clear') opts.clear = true;
    else if (a === '--reset') opts.reset = true;
    else if (a === '--probe') opts.probe = true;
  }
  return opts;
}

async function post(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

async function probe() {
  const net = await (await fetch(`${BASE}/__net`)).json();
  console.log(`当前网速: ${net.mode}`);
  const docs = ['install', 'calibration', 'maintenance'];
  for (const id of docs) {
    const t0 = Date.now();
    const res = await fetch(`${BASE}/docs/${id}/data.json`, { headers: { 'cache-control': 'no-store' } });
    const buf = await res.arrayBuffer();
    console.log(`  ${id}/data.json  ${buf.byteLength} B  ${Date.now() - t0} ms`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.reset) {
    await post('/__fault', { clear: true });
    await post('/__net', { mode: 'fast' });
    console.log('已恢复：快速网 + 无故障注入');
  }
  if (opts.clear) {
    await post('/__fault', { clear: true });
    console.log('已清除预热故障注入');
  }
  if (opts.net) {
    await post('/__net', { mode: opts.net });
    console.log(`网速切换为 ${opts.net}`);
  }
  if (opts.fault) {
    const pattern = shortFaults[opts.fault] || opts.fault;
    await post('/__fault', { mode: 'prewarm-503', pattern, count: 1 });
    console.log(`预热故障已注入：${pattern} 的第一次预热请求返回 503`);
  }
  if (opts.probe) await probe();

  if (!opts.net && !opts.fault && !opts.clear && !opts.reset && !opts.probe) {
    const routes = await (await fetch(`${BASE}/routes.json`)).json();
    console.log(`服务: ${BASE}`);
    console.log(`网速: ${routes.net.current}（${Object.keys(routes.net.modes).join(' / ')}）`);
    console.log(`故障: ${routes.fault.current.mode}`);
    console.log('\n可重放入口（把 URL 粘到浏览器即可，参数会写入服务器状态）:');
    for (const r of routes.routes) console.log(`  ${r.method.padEnd(4)} ${r.path.padEnd(26)} ${r.note}`);
    console.log('\n常用组合:');
    console.log(`  ${BASE}/?strategy=eager&net=slow          划过即下，慢网`);
    console.log(`  ${BASE}/?strategy=intent&net=slow         停留后预热 + 限额`);
    console.log(`  ${BASE}/?strategy=shell&net=slow3g        外壳优先，极慢网`);
    console.log(`  ${BASE}/?strategy=intent&net=slow&fault=prewarm-503:/docs/calibration/data.json`);
    console.log(`  ${BASE}/docs/install/                    安装说明（可单独访问）`);
    console.log(`  ${BASE}/docs/calibration/                校准说明`);
    console.log(`  ${BASE}/docs/maintenance/                保养说明`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
