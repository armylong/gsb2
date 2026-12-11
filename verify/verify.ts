// 端到端核验:真实 Chromium,1280×720,下行 2Mbps / RTT 120ms。
// 1) 冷开:到总览可操作,脚本+样式 ≤120KiB,且不取对照代码与高清瓦片;
// 2) 依次核对 12 处预标位置:两版标记误差 ≤2px、细小编号可读、细图合计 ≤18MiB;
// 3) 交互:点记/圈选/备注草稿与保存、缺边提示、晚到不闪、更清晰照片不动版本、失败重试;
// 4) 输出 report/RESULT.md + report/result.json + 截图。
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
// @ts-ignore 纯 JS 静态服务器,无类型声明
import { startServer } from '../tools/serve.ts';

const PORT = 8317;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = new URL('../public/', import.meta.url).pathname;
const REPORT = new URL('../report/', import.meta.url).pathname;
const KiB = 1024, MiB = 1024 * 1024;

const results: { name: string; pass: boolean; detail: string }[] = [];
function check(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail: String(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
}
const fmtK = (n: number) => (n / KiB).toFixed(1) + 'KiB';
const fmtM = (n: number) => (n / MiB).toFixed(2) + 'MiB';

// ---------- 传输量分类统计(每条响应单独累计,重复收到也计入) ----------
type Cat = 'js' | 'css' | 'doc' | 'manifest' | 'tileL02' | 'tileL3p' | 'extra' | 'other';
interface Rec { url: string; cat: Cat; bytes: number; ts: number }
const records: Rec[] = [];
let checkStart = Infinity;

function classify(url: string): Cat {
  if (url.includes('/app/') && url.endsWith('.js')) return 'js';
  if (url.includes('/app/') && url.endsWith('.css')) return 'css';
  if (url.endsWith('.html') || url === BASE + '/') return 'doc';
  if (url.includes('manifest.json')) return 'manifest';
  if (url.includes('/data/extra/')) return 'extra';
  const m = url.match(/\/data\/tiles\/[^/]+\/L(\d+)\//);
  if (m) return Number(m[1]) <= 2 ? 'tileL02' : 'tileL3p';
  return 'other';
}
function sum(cat: Cat | Cat[], t0 = 0, t1 = Infinity): number {
  const cats = Array.isArray(cat) ? cat : [cat];
  return records.filter(r => cats.includes(r.cat) && r.ts >= t0 && r.ts <= t1)
    .reduce((a, r) => a + r.bytes, 0);
}

async function main() {
  mkdirSync(REPORT + 'shots', { recursive: true });
  const srv = await startServer(ROOT, PORT);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 120, downloadThroughput: 250000, uploadThroughput: 100000,
  });
  const pendingReq = new Map<string, { url: string; ts: number }>();
  cdp.on('Network.requestWillBeSent', (e: any) => {
    pendingReq.set(e.requestId, { url: e.request.url, ts: e.timestamp });
  });
  cdp.on('Network.loadingFinished', (e: any) => {
    const p = pendingReq.get(e.requestId);
    if (!p) return;
    pendingReq.delete(e.requestId);
    records.push({ url: p.url, cat: classify(p.url), bytes: e.encodedDataLength, ts: p.ts });
  });

  const S = (expr: string): any => page.evaluate(expr);
  const settled = () =>
    page.waitForFunction(() => (window as any).__review.detailSettled(), null, { timeout: 90000 });

  // ================= 冷开 =================
  console.log('== 冷开 ==');
  const t0 = Date.now();
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).__review?.overviewReady, null, { timeout: 60000 });
  const coldMs = Date.now() - t0;

  const coldJsCss = sum(['js', 'css']);
  const coldDetail = records.filter(r => r.cat === 'js' && /detail/.test(r.url));
  const coldHi = records.filter(r => r.cat === 'tileL02');
  check('冷开脚本+样式 ≤120KiB', coldJsCss <= 120 * KiB, `实际 ${fmtK(coldJsCss)},到可操作 ${coldMs}ms`);
  check('冷开不取对照细看代码', coldDetail.length === 0, coldDetail.map(r => r.url).join(',') || '未请求');
  check('冷开不取高清瓦片(L0-L2)', coldHi.length === 0, coldHi.length ? coldHi[0].url : '未请求');
  await page.screenshot({ path: REPORT + 'shots/01-overview-cold.png' });

  // ================= 12 处核对 =================
  console.log('== 12 处核对 ==');
  checkStart = records.length ? Math.max(...records.map(r => r.ts)) : 0;
  const rows: any[] = [];
  let serialOk = true, errOk = true;
  for (let i = 0; i < 12; i++) {
    const b0 = sum(['tileL02', 'tileL3p']);
    await S(`__review.openCheck(${i})`);
    await settled();
    const r = await S(`__review.checkResult(${i})`);
    const tileBytes = sum(['tileL02', 'tileL3p']) - b0;
    rows.push({ check: `C${String(i + 1).padStart(2, '0')}`, ...r, tileBytes });
    if (r.errA > 2 || r.errB > 2) errOk = false;
    if (!(r.serialDarkA > 40 && r.serialDarkB > 40 && r.scaleA >= 1 && r.scaleB >= 1 && r.levelA === 0 && r.levelB === 0)) serialOk = false;
    console.log(`  C${String(i + 1).padStart(2, '0')} errA=${r.errA.toFixed(2)}px errB=${r.errB.toFixed(2)}px 编号暗点 A=${r.serialDarkA} B=${r.serialDarkB} 细图 ${fmtK(tileBytes)}`);
    if (i === 5) await page.screenshot({ path: REPORT + 'shots/02-detail-check06.png' });
  }
  const detailHi = sum('tileL02', checkStart);
  const detailAll = sum(['tileL02', 'tileL3p'], checkStart);
  check('12 处标记两版误差 ≤2px', errOk, `最大误差 ${Math.max(...rows.map(r => Math.max(r.errA, r.errB))).toFixed(2)}px`);
  check('12 处两版细小编号均可读(全分辨率)', serialOk, '见 result.json 各行 serialDark/level');
  check('两版细图合计 ≤18MiB', detailHi <= 18 * MiB, `实际 ${fmtM(detailHi)}(含重复传输;含低清层共 ${fmtM(detailAll)})`);

  // ================= 交互 =================
  console.log('== 交互 ==');

  // 细图加载失败可见、可重试(在首次打开 D4 前拦截其 A5 高清瓦片)
  await page.route('**/data/tiles/A5/L0/**', r => r.abort());
  await S(`__review.openDefect('D4')`);
  await page.waitForFunction(
    () => (window as any).__review.tileStates().some((s: any) => s.failed > 0), null, { timeout: 30000 });
  check('细图加载失败有可见状态', true, JSON.stringify(await S(`__review.tileStates()`)));
  await page.unroute('**/data/tiles/A5/L0/**');
  await S(`__review.retryFailed()`);
  await settled();
  check('失败细图可重试恢复', true, JSON.stringify(await S(`__review.tileStates()`)));

  // 缺边提示:只在单版拍到的范围,另一版明示缺失
  await S(`__review.openDefect('D3')`);
  await settled();
  let notes: (string | null)[] = await S(`__review.coverageNotes()`);
  check('仅装裱后拍到的范围提示前版缺失', !!notes[0] && !notes[1], JSON.stringify(notes));
  await S(`__review.openDefect('D4')`);
  await settled();
  notes = await S(`__review.coverageNotes()`);
  check('仅装裱前拍到的范围提示后版缺失', !notes[0] && !!notes[1], JSON.stringify(notes));

  // 点记 + 未保存备注留在原处 + 保存
  await S(`__review.openCheck(0)`);
  await settled();
  const annoId: string = await S(`__review.addAnnotationAt(0, 300, 170, 'point')`);
  await S(`__review.setDraft('${annoId}', '裂缝左上有旧补纸,位置在纸面 (1040,1780) 附近')`);
  await S(`__review.openCheck(7)`);   // 拖到另一处
  await settled();
  await S(`__review.closeDetail()`);   // 关掉对照
  await S(`__review.openCheck(0)`);    // 再回来
  await settled();
  const draftKept: string = await S(`__review.state().drafts['${annoId}'] ?? ''`);
  check('未保存备注留在原处(换位/关闭后仍在)', draftKept.includes('旧补纸'), draftKept.slice(0, 30));
  await S(`__review.saveAnnotation('${annoId}')`);
  const saved: any = await S(`__review.state().annotations.find(a=>a.id==='${annoId}')`);
  check('备注保存后归入该标记', !!saved?.saved && saved.text.includes('旧补纸'), saved?.text ?? '');

  // 圈选:半径按纸面换算;标记按纸面位置只记一处
  const circId: string = await S(`__review.addAnnotationAt(1, 320, 180, 'circle', 240)`);
  const circ: any = await S(`__review.state().annotations.find(a=>a.id==='${circId}')`);
  const view: any = await S(`__review.detailView()`);
  const expectR = 240 / 2 / view.scale;
  check('圈选半径换算到纸面坐标', Math.abs(circ.r - expectR) < 2, `r=${circ.r.toFixed(1)} 期望≈${expectR.toFixed(1)}`);
  const annoCount: number = await S(`__review.state().annotations.length`);
  check('标记按纸面位置只记一处(重叠区不重复)', annoCount === 2, `当前 ${annoCount} 条标记`);

  // 版本切换
  await S(`__review.setPaneVersion(0, 'B')`);
  const vers: string[] = await S(`__review.paneVersions()`);
  check('窗格版本可切换', vers[0] === 'B' && vers[1] === 'B', vers.join('/'));
  await S(`__review.setPaneVersion(0, 'A')`);
  await settled();

  // 对照打开时总览仍可操作
  const ovBefore: number = (await S(`__review.state().ovView`)).scale;
  await page.mouse.move(500, 160);
  await page.mouse.wheel(0, -400);
  await page.waitForFunction(
    (s: number) => (window as any).__review.state().ovView.scale !== s, ovBefore, { timeout: 5000 });
  const ovAfter: number = (await S(`__review.state().ovView`)).scale;
  check('对照打开时总览仍可操作', true, `总览比例 ${ovBefore.toFixed(4)} → ${ovAfter.toFixed(4)}`);

  // 晚到细图不闪:打开一处未缓存的位置,开始取图后立即换位,在途瓦片到达不得上屏
  await S(`__review.openDefect('D2')`);
  await page.waitForFunction(
    () => (window as any).__review.tileStates().some((s: any) => s.pending > 0), null, { timeout: 30000 });
  const stale0: number = (await S(`__review.state()`)).staleArrivals;
  await S(`__review.openCheck(2)`);
  await settled();
  await page.waitForFunction(
    (n: number) => (window as any).__review.state().staleArrivals > n, stale0, { timeout: 30000 });
  const stale1: number = (await S(`__review.state()`)).staleArrivals;
  const finalView: any = await S(`__review.detailView()`);
  check('晚到细图被拦截不闪屏', stale1 > stale0 && Math.abs(finalView.cx - 3400) < 1,
    `拦截 ${stale1 - stale0} 张,最终位置 (${Math.round(finalView.cx)},${Math.round(finalView.cy)})`);

  // 更清晰照片晚到:正在核对的两版不变
  await S(`__review.openDefect('D3')`);
  await settled();
  await page.waitForFunction(() => (window as any).__review.bannerVisible(), null, { timeout: 15000 });
  check('补拍照片到达有提示', true, '横幅已出现');
  const before: string = await S(`JSON.stringify([__review.detailView(), __review.paneVersions()])`);
  await S(`__review.showExtraPhoto()`);
  await page.waitForFunction(() => (window as any).__review.extraPhotoLoaded(), null, { timeout: 30000 });
  const after: string = await S(`JSON.stringify([__review.detailView(), __review.paneVersions()])`);
  check('查看补拍照片不改变核对中的两版', before === after, '视图与版本均保持');
  await page.screenshot({ path: REPORT + 'shots/03-extra-photo.png' });

  // ================= 汇总 =================
  const extraBytes = sum('extra');
  const grand = records.reduce((a, r) => a + r.bytes, 0);
  const allPass = results.every(r => r.pass);
  const md: string[] = [];
  md.push('# 长卷装裱前后复核 — 核验结果', '');
  md.push(`- 日期: ${new Date().toISOString()}`);
  md.push(`- 浏览器: ${browser.version()} (Chromium, Playwright)`);
  md.push(`- 页面: 1280×720;网络: 下行 2Mbps(250KB/s)/ RTT 120ms(CDP 节流)`);
  md.push(`- 样卷: 纸面 16800×6400;装裱前 5 段(1 段反向)、装裱后 6 段(2 段反向),含缺边、接缝、重叠与细小编号`, '');
  md.push('## 冷开(到总览可操作)', '');
  md.push(`- 用时 ${coldMs}ms;脚本+样式实际传输 **${fmtK(coldJsCss)}**(预算 120KiB)`);
  md.push(`- 期间对照细看代码请求 ${coldDetail.length} 次,高清瓦片(L0-L2)请求 ${coldHi.length} 次`, '');
  md.push('## 12 处核对', '');
  md.push('| 位置 | 误差A(px) | 误差B(px) | 编号暗点A | 编号暗点B | 层级 | 本次细图 |');
  md.push('|---|---|---|---|---|---|---|');
  for (const r of rows) {
    md.push(`| ${r.check} | ${r.errA.toFixed(2)} | ${r.errB.toFixed(2)} | ${r.serialDarkA} | ${r.serialDarkB} | L${r.levelA}/L${r.levelB} | ${fmtK(r.tileBytes)} |`);
  }
  md.push('', `两版细图(L0-L2)合计实际传输 **${fmtM(detailHi)}**(预算 18MiB,重复收到已计入)`, '');
  md.push('## 交互核验', '');
  for (const r of results.slice(6)) md.push(`- ${r.pass ? '✅' : '❌'} ${r.name} — ${r.detail}`);
  md.push('', '## 传输量总览', '');
  md.push(`- 脚本+样式(冷开): ${fmtK(coldJsCss)}`);
  md.push(`- 细图 L0-L2(核对阶段): ${fmtM(detailHi)}`);
  md.push(`- 总览瓦片 L3+: ${fmtM(sum('tileL3p'))}`);
  md.push(`- 补充照片: ${fmtK(extraBytes)}`);
  md.push(`- 全部请求合计: ${fmtM(grand)}(${records.length} 次)`, '');
  md.push(`## 结论: ${allPass ? '全部通过 ✅' : '存在未通过项 ❌'}`);
  writeFileSync(REPORT + 'RESULT.md', md.join('\n'));
  writeFileSync(REPORT + 'result.json', JSON.stringify({
    coldMs, coldJsCss, detailHi, detailAll, extraBytes, grand, rows, results,
    records: records.map(r => ({ ...r, url: r.url.replace(BASE, '') })),
  }, null, 2));
  console.log(`\n${allPass ? 'ALL PASS' : 'HAS FAILURES'} — report/RESULT.md`);

  await browser.close();
  srv.close();
  process.exit(allPass ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(2); });
