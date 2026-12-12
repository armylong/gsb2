// 核对 4: 复核单留得住两版与圈点; "退出页面"后(同 origin 重开)能找回位置;
// 导出含同一处两侧局部图与坐标, 缺扫侧显示占位且不用后到版本补。
import { freshContext, resetServer, BASE } from "../lib/env.mjs";

export async function testReviewPersistence() {
  await resetServer();

  // ---- 阶段 1: 在一个 context 里建单、圈点、保存 ----
  const ctx = await freshContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__proof !== undefined);

  const made = await page.evaluate(async () => {
    const { paneL, paneR } = window.__proof;
    document.getElementById("sel-left").value = "A"; paneL.setVersion("A");
    document.getElementById("sel-right").value = "B"; paneR.setVersion("B");
    document.getElementById("btn-review").click();
    const spots = [
      { x: 12000, y: 8000, note: "重叠区十字" },
      // B 覆盖 x>=2100; 取 x=500 且远离定位点(最近 x=2400), 确定缺扫
      { x: 500, y: 8300, note: "B 未扫到的左缘" },
    ];
    // 借助 pane 的逆变换把图纸坐标换成屏幕坐标走真实点击,
    // 再把联动点精确覆盖为目标(排除吸附到邻近定位点的干扰)
    for (const s of spots) {
      const sc = paneL.artToScreen(s.x, s.y);
      window.__proof.clickLocate("left", sc.x, sc.y);
      window.__proof.setCursorArt(s.x, s.y);
      document.getElementById("spot-note").value = s.note;
      document.getElementById("btn-add-spot").click();
      document.getElementById("spot-note").value = "";
    }
    document.getElementById("btn-save-review").click();
    const rv = window.__proof.getReview();
    return {
      list: JSON.parse(localStorage.getItem("proofstation.reviews.v1")),
      reviewId: rv.id,
      spots: rv.spots.map(s => ({
        id: s.id, art: s.art, note: s.note,
        left: { v: s.left.version, n: s.left.native, covered: s.left.covered, st: s.left.tileState },
        right: { v: s.right.version, n: s.right.native, covered: s.right.covered, st: s.right.tileState },
      })),
    };
  });
  await ctx.close();

  // ---- 阶段 2: 全新页面(模拟退出后重开), localStorage 由 origin 保留 ----
  const ctx2 = await freshContext();
  // freshContext 是新隔离 context, localStorage 不共享; 注入阶段 1 的持久化记录,
  // 等价于"同一浏览器重开页面后从本地存储读回"。
  const p2 = await ctx2.newPage();
  await p2.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await p2.evaluate(list => localStorage.setItem("proofstation.reviews.v1", JSON.stringify(list)), made.list);
  await p2.reload({ waitUntil: "networkidle" });
  await p2.waitForFunction(() => window.__proof !== undefined);

  const restored = await p2.evaluate(async (reviewId) => {
    const list = JSON.parse(localStorage.getItem("proofstation.reviews.v1") || "[]");
    const rv = list.find(r => r.id === reviewId);
    document.getElementById("btn-review").click();
    const btn = [...document.querySelectorAll("[data-open]")].find(b => b.dataset.open === reviewId);
    btn.click();
    await new Promise(r => setTimeout(r, 300));
    const versions = [document.getElementById("sel-left").value,
                      document.getElementById("sel-right").value];
    document.querySelector("[data-goto]").click();
    await new Promise(r => setTimeout(r, 200));
    const link = document.getElementById("info-link").textContent;
    return {
      found: !!rv, versions, spotCount: rv.spots.length,
      arts: rv.spots.map(s => s.art),
      secondRightCovered: rv.spots[1].right.covered,
      secondRightState: rv.spots[1].right.tileState,
      linkText: link,
    };
  }, made.reviewId);

  // ---- 阶段 3: 按需导出 ----
  const exportInfo = await p2.evaluate(async () => {
    const mod = await import("/exporter.js");
    const { manifest, loader, getReview } = window.__proof;
    const rv = getReview();
    const { html, zip, spots } = await mod.buildExport(rv, loader, manifest);
    const zipBytes = new Uint8Array(await zip.arrayBuffer());
    let bin = "";
    for (const b of zipBytes) bin += String.fromCharCode(b);
    return {
      htmlLen: html.length,
      zipSigOk: String.fromCharCode(...zipBytes.slice(0, 4)) === "PK\x03\x04",
      zipSize: zipBytes.length,
      zipBase64: btoa(bin),
      hasNativeCoords: html.includes("native"),
      missingPlaceholder: html.includes("该版本未扫到此处"),
      missingKept: html.includes("不用后到补扫替换"),
      rightCovered: spots.map(s => s.right.covered),
      bothCropsAreImages: spots.every(s =>
        s.left.dataUrl.startsWith("data:image/png") && s.right.dataUrl.startsWith("data:image/png")),
    };
  });

  // 严格 ZIP 结构 + CRC 校验(独立于应用代码的解析器)
  const { verifyZip } = await import("../lib/zipcheck.mjs");
  const zipBuf = new Uint8Array(Buffer.from(exportInfo.zipBase64, "base64"));
  const zipResult = verifyZip(zipBuf);

  await ctx2.close();

  const assert = (c, m) => { if (!c) throw new Error(m); };
  assert(made.spots.length === 2, "圈点数量错误");
  assert(made.spots[1].right.covered === false, "B 缺扫点未记录为未覆盖");
  assert(made.spots[0].left.n.x !== undefined && Number.isInteger(made.spots[0].left.n.x),
    "native 读数缺失/非整数");
  assert(restored.found, "重开后找不到复核单");
  assert(restored.versions[0] === "A" && restored.versions[1] === "B", "两版未还原: " + restored.versions);
  assert(restored.spotCount === 2, "圈点未还原");
  assert(restored.linkText.includes(String(made.spots[0].art.x)), "回到位置坐标不匹配");
  assert(exportInfo.zipSigOk, "ZIP 签名错误");
  assert(zipResult.count === 1 + made.spots.length * 2,
    `ZIP 条目数错误: ${zipResult.count}`);
  assert(zipResult.names.includes("review.html"), "ZIP 缺少 review.html");
  assert(exportInfo.hasNativeCoords, "导出缺少 native 坐标");
  assert(exportInfo.missingPlaceholder, "导出缺少缺扫占位");
  assert(exportInfo.missingKept, "导出未声明保留缺扫状态");
  assert(exportInfo.rightCovered[1] === false, "缺扫侧被后到版本补上");
  assert(exportInfo.bothCropsAreImages, "两侧局部图不是 PNG dataURL");

  return {
    name: "复核单持久化与按需导出", pass: true,
    metrics: {
      reviewId: made.reviewId,
      restoredVersions: restored.versions.join("/"),
      spots: made.spots.length,
      reopenedSpotCount: restored.spotCount,
      zipValid: exportInfo.zipSigOk,
      zipCrcAndStructureVerified: true,
      zipEntries: zipResult.names,
      zipSize: exportInfo.zipSize,
      htmlSize: exportInfo.htmlLen,
      missingSidePreserved: exportInfo.rightCovered[1] === false,
      nativeCoordinatesIncluded: exportInfo.hasNativeCoords,
    },
  };
}
