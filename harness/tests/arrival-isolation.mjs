// 核对 3: 补扫件迟到/换版/拖动时, 旧请求结果不能贴到当前画面;
// 同一侧读数与缺扫提示对应同一版; 补扫(B2)不能替掉复核中的旧版(B)。
import { freshContext, resetServer, BASE } from "../lib/env.mjs";

const unpack = k => [k >> 20, (k >> 10) & 1023, k & 1023];

export async function testArrivalIsolation() {
  await resetServer();
  const ctx = await freshContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__proof !== undefined);

  const info = await page.evaluate(async (unpackSrc) => {
    const { loader, paneL, paneR, manifest } = window.__proof;
    const up = new Function("k", `return (${unpackSrc})(k);`);
    const vB = manifest.versions.find(v => v.id === "B");
    const vB2 = manifest.versions.find(v => v.id === "B2");
    const [plv, ptx, pty] = up(vB.pending[0]);
    const [mlv, mtx, mty] = up(vB.missing[0]);
    // 找一个 B 的 present 瓦片(不在 pending/missing 集合中)
    const pSet = new Set(vB.pending), mSet = new Set(vB.missing);
    let presentKey = null;
    for (let ty = 0; ty < 62 && !presentKey; ty++)
      for (let tx = 0; tx < 92 && !presentKey; tx++) {
        const k = (tx << 10) | ty;
        if (!pSet.has(k) && !mSet.has(k)) presentKey = [0, tx, ty];
      }
    const [slv, stx, sty] = presentKey;
    const report = {};

    // (1) 初始 pending / missing
    report.initialPending = loader.tileState("B", plv, ptx, pty);
    report.initialMissing = loader.tileState("B", mlv, mtx, mty);

    // (2) 换版提升代次; 用 present 瓦片发在途请求, 旧 gen 结果回来判 stale
    const genBefore = loader.currentGen();
    // 先在旧 gen 发起真实 fetch(不 await), 再换版作废代次
    const inFlight = loader.getTile("B", slv, stx, sty, genBefore);
    paneR.setVersion("B2");
    report.genBumpedOnSwitch = loader.currentGen() > genBefore;
    const staleResult = await inFlight;
    report.oldGenResultState = staleResult.state; // 期望 "stale"
    // pending 瓦片不发 fetch, 任何代次都只回 pending
    const pendResult = await loader.getTile("B", plv, ptx, pty, loader.currentGen());
    report.pendingNotFetched = pendResult.state;

    // (3) 缓存按版本隔离: 两个独立 Map
    report.cacheMapsDistinct = loader.cache.get("B") !== loader.cache.get("B2");

    // (4) 迟到细图只影响本版本
    loader.noteArrivals("B", [`${plv},${ptx},${pty}`]);
    report.afterArrivalB = loader.tileState("B", plv, ptx, pty);
    // B2 同坐标(若它也是 pending, 应保持 pending)
    const b2State = loader.tileState("B2", plv, ptx, pty);
    report.b2NotPromotedByB = b2State !== "present" ||
      !vB2.pending.includes((plv << 20) | (ptx << 10) | pty);

    // (5) reconcile: 给空 pending(全到), B 的 pending 应全部转 present,
    //     但 missing 不变
    loader.reconcile("B", []);
    report.afterReconcilePending = loader.tileState("B", plv, ptx, pty);
    report.missingStaysMissing = loader.tileState("B", mlv, mtx, mty);

    // (6) 复核单版本钉住: 先在右版=B 时圈点钉住, 再切到补扫 B2, 单子仍记 B
    paneR.setVersion("B");
    document.getElementById("btn-review").click();
    window.__proof.clickLocate("left", 300, 300);
    document.getElementById("btn-add-spot").click();
    const pinnedAtCreate = window.__proof.getReview().rightVersion;
    paneR.setVersion("B2");
    const rv = window.__proof.getReview();
    report.pinnedAtCreate = pinnedAtCreate;
    report.reviewPinnedRight = rv?.rightVersion;
    report.spotRightVersion = rv?.spots[0]?.right.version;
    report.spotRightNative = rv?.spots[0]?.right.native;
    return report;
  }, unpack.toString());

  await ctx.close();

  const assert = (c, m) => { if (!c) throw new Error(m); };
  assert(info.initialPending === "pending", "初始 pending 错误: " + info.initialPending);
  assert(info.initialMissing === "missing", "初始 missing 错误");
  assert(info.genBumpedOnSwitch, "换版未提升 loadGen");
  assert(info.oldGenResultState === "stale", "旧代次结果未丢弃: " + info.oldGenResultState);
  assert(info.pendingNotFetched === "pending", "pending 瓦片不应发起 fetch");
  assert(info.cacheMapsDistinct, "版本缓存未隔离");
  assert(info.afterArrivalB === "present", "到达后 pending 未转 present");
  assert(info.b2NotPromotedByB, "B 的到达污染了 B2");
  assert(info.afterReconcilePending === "present", "reconcile 后未转 present");
  assert(info.missingStaysMissing === "missing", "missing 被错误翻转");
  assert(info.pinnedAtCreate === "B", "圈点时未钉住 B");
  assert(info.reviewPinnedRight === "B", `换版后复核单被改成: ${info.reviewPinnedRight}`);
  assert(info.spotRightVersion === "B", `圈点记录了当前版 B2 而非复核版 B`);
  assert(Number.isInteger(info.spotRightNative.x) && Number.isInteger(info.spotRightNative.y),
    "圈点 native 读数非整数");

  return {
    name: "补扫隔离与版本钉住", pass: true,
    metrics: {
      genBumped: info.genBumpedOnSwitch,
      staleDiscarded: info.oldGenResultState === "stale",
      perVersionCache: info.cacheMapsDistinct,
      arrivalScopedToVersion: info.b2NotPromotedByB,
      missingImmutable: info.missingStaysMissing === "missing",
      reviewPinned: `A/${info.reviewPinnedRight}`,
    },
  };
}
