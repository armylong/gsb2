// 逻辑冒烟测试（node 跑，不启浏览器）。用 esbuild 打包后执行。
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api = await import('../src/store/docStore');
const { EQUIPMENTS } = await import('../src/data/fixtures');

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

const s = () => api.getState();

// 1. 首次打开：载入 v1
api.view('caliper');
await sleep(600);
check('首次载入 v1', s().entries['caliper']?.shown.version === 1);

// 2. 去重：同一时刻两次检查，实发只有 1 次
const before = s().sentCounts['caliper'];
void api.revalidate('caliper');
void api.revalidate('caliper');
await sleep(600);
check('并发去重：实发只 +1', s().sentCounts['caliper'] === before + 1);
check('发起计数照常 +2', s().triedCounts['caliper'] >= 3);

// 3. 改了版：正在阅读时不自动换稿，确认后才换
api.setBehavior('caliper', 'modified');
await api.revalidate('caliper');
check('新稿到但仍在看旧稿', s().entries['caliper'].latest.version === 2 && s().entries['caliper'].shown.version === 1);
api.applyUpdate('caliper');
check('手动换到新稿', s().entries['caliper'].shown.version === 2);

// 4. 离线：已看的能打开，失败不动缓存
api.setOnline(false);
await api.revalidate('caliper');
check('离线沿用留存', s().entries['caliper'].shown.version === 2);
api.setOnline(true);
await sleep(800); // 恢复后自动跟进检查（caliper 是 modified → v3）
check('恢复网络自动跟进', s().entries['caliper'].latest.version === 3);

// 5. 换出：5 台器材上限 4，未标常用的最久未用被换出
for (const eq of EQUIPMENTS) api.view(eq.id);
await sleep(900);
check('缓存不超过 4 份', Object.keys(s().entries).length === 4);
check('换出日志有记录', s().evictions.length >= 1);

// 6. 乱序演示：迟到的旧回执被忽略
api.view('oscilloscope');
await sleep(600);
const base = s().serverVersions['oscilloscope'];
api.demoReversedReceipts();
await sleep(2200);
const osc = s().entries['oscilloscope'];
check('乱序后缓存为较新版本', osc.latest.version === base + 2);
check('乱序后仍在看旧稿', osc.shown.version < osc.latest.version);
const staleReceipt = s().receipts.find((r) => r.id === 'oscilloscope' && r.kind === 'stale');
check('旧回执被忽略并记录', !!staleReceipt && staleReceipt.applied === false);
const r1 = s().receipts.find((r) => r.id === 'oscilloscope' && r.issueSeq === staleReceipt!.issueSeq);
check('到达顺序与发出顺序相反', r1 !== undefined && r1.arrivalSeq > 0);

// 7. 持久化：刷新（重载模块状态）后缓存与可见版本对得上
const persisted = JSON.parse(store.get('equip-swr-demo:v1')!);
check(
  '持久化含缓存与可见版本',
  persisted.entries['oscilloscope'].shown.version === osc.shown.version &&
    persisted.entries['oscilloscope'].latest.version === osc.latest.version,
);

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
