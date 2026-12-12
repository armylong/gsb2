// 核对 5: 冷开到双图总览可定位, 图像网络传输总量 <= 640 KiB;
// 且只看图/圈位置时不下载任何预览/导出专用资源, 打开预览才加载。
import { freshContext, resetServer, BASE } from "../lib/env.mjs";

const KIB = 1024;
const LIMIT = 640 * KIB;

export async function testColdStart() {
  await resetServer();
  const ctx = await freshContext();
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");

  const metaByReq = new Map();
  cdp.on("Network.responseReceived", e =>
    metaByReq.set(e.requestId, { url: e.response.url, type: e.type, mime: e.response.mimeType }));
  const bytesByReq = new Map();
  cdp.on("Network.loadingFinished", e =>
    bytesByReq.set(e.requestId, e.encodedDataLength));
  const urlByReq = new Map();
  cdp.on("Network.requestWillBeSent", e => urlByReq.set(e.requestId, e.request.url));

  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => window.__proof.paneL.frameCount > 0 && window.__proof.paneR.frameCount > 0,
    { timeout: 8000 });
  // 总览可定位: 点击左图, 右侧出现读数
  await page.mouse.click(400, 400);
  await page.waitForFunction(() =>
    document.getElementById("readout-right").textContent.includes("native"));
  // 给补扫轮询一个观察窗口, 确认未启动时没有 /api/state 流量
  await page.waitForTimeout(1200);

  const rows = [];
  for (const [id, bytes] of bytesByReq) {
    const url = (urlByReq.get(id) ?? "").replace(BASE, "");
    const m = metaByReq.get(id);
    rows.push({ url, bytes, type: m?.type, mime: m?.mime });
  }
  // 图像瓦片(无论 CDP 归为 Fetch 还是 Image)
  const tileRows = rows.filter(r => r.url.startsWith("/api/tile/"));
  const imageBytes = tileRows.reduce((a, r) => a + r.bytes, 0);
  const totalBytes = rows.reduce((a, r) => a + r.bytes, 0);
  const manifestBytes = rows.find(r => r.url === "/api/manifest")?.bytes ?? 0;
  const statePolls = rows.filter(r => r.url === "/api/state").length;

  // 只看图阶段: 不得出现导出/预览/zip 资源, 不得有 state 轮询
  const leaked = rows.filter(r => /exporter\.js|\.zip|review\.html|export/.test(r.url));

  // 打开复核单 -> 圈点 -> 打开预览, exporter 必须在此时才被请求
  const before = new Set(rows.map(r => r.url));
  await page.evaluate(() => document.getElementById("btn-review").click());
  await page.evaluate(() => document.getElementById("btn-add-spot").click());
  const exporterSeen = new Promise(resolve => {
    const handler = e => {
      if (e.response.url.includes("exporter.js")) { cdp.off("Network.responseReceived", handler); resolve(true); }
    };
    cdp.on("Network.responseReceived", handler);
    setTimeout(() => resolve(false), 6000);
  });
  await page.click("#btn-preview");
  const lazyOk = await exporterSeen;
  await page.waitForFunction(() => document.querySelector("#preview-slot iframe") !== null,
    { timeout: 8000 });

  await ctx.close();

  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  assert(imageBytes <= LIMIT,
    `冷开图像传输 ${imageBytes}B 超 ${LIMIT}B (${(imageBytes / KIB).toFixed(1)} KiB)`);
  assert(tileRows.length > 0, "冷开没有任何瓦片传输");
  assert(leaked.length === 0, `只看图阶段出现导出/预览资源: ${JSON.stringify(leaked)}`);
  assert(statePolls === 0, `补扫未启动却有 ${statePolls} 次 state 轮询`);
  assert(lazyOk, "exporter.js 未在打开预览时按需加载");
  assert(!before.has("/exporter.js"), "exporter 在只看图阶段已被预取");

  return {
    name: "冷开传输量与按需导出",
    pass: true,
    metrics: {
      imageBytes, imageKiB: +(imageBytes / KIB).toFixed(1),
      limitKiB: 640, headroomKiB: +((LIMIT - imageBytes) / KIB).toFixed(1),
      tileRequests: tileRows.length,
      manifestBytes, totalBytes,
      statePollsWhenIdle: statePolls,
      exporterLazyLoaded: lazyOk,
      noExportResourcesWhileViewing: leaked.length === 0,
    },
  };
}
