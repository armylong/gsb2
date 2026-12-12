// 按需导出复核单。平时(只看图/圈位置)完全不加载本模块, 不产生任何
// 预览/导出专用网络请求。打开预览时才动态 import, 并即时抓取两侧局部图。
//
// 导出为一个自包含 HTML(图片以 dataURL 内嵌), 另附 ZIP(store 方式,
// 纯手写无依赖)。缺扫侧不放任何后到版本的图, 只生成占位说明图。

import { fwdNative, inCoverage } from "./xform.js";

const CROP_NATIVE_RADIUS = 200; // 局部图半径(native 原图坐标)

// frozen: 复核当时冻结的 { covered, tileState }。缺扫状态以它为准,
// 绝不因之后补扫到达而改变(需求 4: 不用后到版本补上)。
async function renderCrop(loader, meta, ax, ay, frozen) {
  const covered = frozen ? frozen.covered : inCoverage(meta, ax, ay);
  const c = document.createElement("canvas");
  c.width = 420; c.height = 420;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ece8e1";
  ctx.fillRect(0, 0, 420, 420);
  if (!covered) {
    ctx.strokeStyle = "rgba(120,120,120,0.7)";
    for (let i = -420; i < 420; i += 12) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 420, 420); ctx.stroke();
    }
    ctx.fillStyle = "#555";
    ctx.font = "bold 22px system-ui, sans-serif";
    ctx.fillText("该版本未扫到此处", 70, 205);
    ctx.font = "14px system-ui, sans-serif";
    ctx.fillText("(保留复核当时状态, 不用后到补扫替换)", 48, 232);
    return { id: meta.id, dataUrl: c.toDataURL("image/png"), covered: false };
  }
  const center = fwdNative(meta, ax, ay);
  // 用层 0 瓦片拼出 400x400 native 区域
  const n0x = Math.round(center.x - CROP_NATIVE_RADIUS);
  const n0y = Math.round(center.y - CROP_NATIVE_RADIUS);
  const TILE = 256;
  const tx0 = Math.floor(n0x / TILE), ty0 = Math.floor(n0y / TILE);
  const tx1 = Math.floor((n0x + 400) / TILE), ty1 = Math.floor((n0y + 400) / TILE);
  const gen = loader.currentGen();
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const state = loader.tileState(meta.id, 0, tx, ty);
      if (state === "missing") {
        ctx.fillStyle = "#d8d2c6";
        ctx.fillRect(tx * TILE - n0x, ty * TILE - n0y, TILE, TILE);
        continue;
      }
      let r = await loader.getTile(meta.id, 0, tx, ty, gen);
      let img = r.img;
      if (!img) {
        // 细图未到: 用最粗可用层回退, 并打水印标明
        const fb = loader.fallbackLevel(meta.id, 0, tx, ty);
        if (fb) {
          const rf = await loader.getTile(meta.id, fb.level, fb.tx, fb.ty, gen);
          img = rf.img;
          if (img) {
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(img,
              tx * TILE - n0x, ty * TILE - n0y,
              TILE, TILE);
            ctx.fillStyle = "rgba(40,60,90,0.25)";
            ctx.fillRect(tx * TILE - n0x, ty * TILE - n0y, TILE, TILE);
            continue;
          }
        }
        ctx.fillStyle = "#cfd6e0";
        ctx.fillRect(tx * TILE - n0x, ty * TILE - n0y, TILE, TILE);
        ctx.fillStyle = "#33507a";
        ctx.font = "12px system-ui";
        ctx.fillText("细图未到", tx * TILE - n0x + 6, ty * TILE - n0y + 20);
        continue;
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, tx * TILE - n0x, ty * TILE - n0y);
    }
  }
  // 中心十字
  const ccx = center.x - n0x, ccy = center.y - n0y;
  ctx.strokeStyle = "#d72f2f"; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(ccx - 14, ccy); ctx.lineTo(ccx + 14, ccy);
  ctx.moveTo(ccx, ccy - 14); ctx.lineTo(ccx, ccy + 14);
  ctx.stroke();
  ctx.strokeStyle = "#fff";
  ctx.strokeRect(ccx - 3.5, ccy - 3.5, 7, 7);
  return { id: meta.id, dataUrl: c.toDataURL("image/png"), covered: true, center };
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

export async function buildExport(review, loader, manifest) {
  const metas = Object.fromEntries(manifest.versions.map(v => [v.id, v]));
  const left = metas[review.leftVersion], right = metas[review.rightVersion];
  const spots = [];
  for (const sp of review.spots) {
    const [lc, rc] = await Promise.all([
      renderCrop(loader, left, sp.art.x, sp.art.y, sp.left),
      renderCrop(loader, right, sp.art.x, sp.art.y, sp.right),
    ]);
    spots.push({ spot: sp, left: lc, right: rc });
  }

  const rows = spots.map(({ spot, left, right }) => `
    <section class="spot">
      <h3>圈点 ${esc(spot.id)} — 图纸坐标 (${spot.art.x}, ${spot.art.y})</h3>
      ${spot.note ? `<p class="note">备注: ${esc(spot.note)}</p>` : ""}
      <div class="crops">
        <figure>
          <figcaption>左 · ${esc(left.id)} · native (${spot.left.native.x}, ${spot.left.native.y})
            ${left.covered ? "" : " · <b>该版本未扫到此处</b>(保留复核当时状态, 不用后到补扫替换)"}
            ${spot.left.tileState === "pending" ? " · 细图未到(粗图)" : ""}</figcaption>
          <img src="${left.dataUrl}" alt="left crop">
        </figure>
        <figure>
          <figcaption>右 · ${esc(right.id)} · native (${spot.right.native.x}, ${spot.right.native.y})
            ${right.covered ? "" : " · <b>该版本未扫到此处</b>(保留复核当时状态, 不用后到补扫替换)"}
            ${spot.right.tileState === "pending" ? " · 细图未到(粗图)" : ""}</figcaption>
          <img src="${right.dataUrl}" alt="right crop">
        </figure>
      </div>
    </section>`).join("\n");

  const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<title>复核单 ${esc(review.id)}</title>
<style>
body{font-family:system-ui,sans-serif;margin:24px;color:#222;background:#faf8f4}
h1{font-size:20px}.meta{color:#666;font-size:13px;margin-bottom:18px}
.spot{border:1px solid #ddd;border-radius:8px;padding:14px;margin-bottom:18px;background:#fff}
.crops{display:flex;gap:16px;flex-wrap:wrap}figure{margin:0}
figcaption{font-size:12px;color:#444;margin-bottom:6px;max-width:420px}
img{width:420px;height:420px;border:1px solid #ccc;image-rendering:pixelated}
.note{color:#8a5a00}
</style></head><body>
<h1>复核单 ${esc(review.id)}</h1>
<div class="meta">
  生成于 ${esc(new Date().toISOString())}<br>
  左版: ${esc(left.id)} — ${esc(left.label)}<br>
  右版: ${esc(right.id)} — ${esc(right.label)}<br>
  图纸尺寸: ${manifest.artwork.w} × ${manifest.artwork.h}
</div>
${rows}
</body></html>`;

  // 手写 ZIP(store, 无压缩依赖); dataURL 解码
  const files = [{ name: "review.html", content: html }];
  for (const { spot, left, right } of spots) {
    files.push({ name: `spot-${spot.id}-${left.id}.png`, content: b64ToBytes(left.dataUrl.split(",")[1]) });
    files.push({ name: `spot-${spot.id}-${right.id}.png`, content: b64ToBytes(right.dataUrl.split(",")[1]) });
  }
  const zip = makeZip(files);
  return { html, zip, spots };
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 最小 ZIP(store, 无压缩)实现: 单块缓冲 + 写入游标,
// 每个 local/central 头独立 DataView, 偏移显式跟踪, 不做视图别名拼接。
function makeZip(files) {
  const enc = new TextEncoder();
  const crcTable = makeCrcTable();
  const prepared = files.map(f => {
    const name = enc.encode(f.name);
    const data = typeof f.content === "string" ? enc.encode(f.content) : f.content;
    return { name, data, crc: crc32(crcTable, data) };
  });

  // 先算总长度, 一次性分配
  let localTotal = 0;
  for (const f of prepared) localTotal += 30 + f.name.length + f.data.length;
  let cdTotal = 0;
  for (const f of prepared) cdTotal += 46 + f.name.length;
  const total = localTotal + cdTotal + 22;
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  let pos = 0;
  const central = [];

  // local file headers + data
  for (const f of prepared) {
    const localOffset = pos;
    dv.setUint32(pos, 0x04034b50, true);
    dv.setUint16(pos + 4, 20, true);
    dv.setUint16(pos + 6, 0, true);
    dv.setUint16(pos + 8, 0, true);   // store
    dv.setUint16(pos + 10, 0, true);
    dv.setUint16(pos + 12, 0, true);
    dv.setUint32(pos + 14, f.crc, true);
    dv.setUint32(pos + 18, f.data.length, true);
    dv.setUint32(pos + 22, f.data.length, true);
    dv.setUint16(pos + 26, f.name.length, true);
    dv.setUint16(pos + 28, 0, true);
    pos += 30;
    buf.set(f.name, pos); pos += f.name.length;
    buf.set(f.data, pos); pos += f.data.length;
    central.push({ f, localOffset });
  }

  // central directory
  const cdStart = pos;
  for (const { f, localOffset } of central) {
    dv.setUint32(pos, 0x02014b50, true);
    dv.setUint16(pos + 4, 20, true);
    dv.setUint16(pos + 6, 20, true);
    dv.setUint16(pos + 8, 0, true);
    dv.setUint16(pos + 10, 0, true);
    dv.setUint16(pos + 12, 0, true);
    dv.setUint16(pos + 14, 0, true);
    dv.setUint32(pos + 16, f.crc, true);
    dv.setUint32(pos + 20, f.data.length, true);
    dv.setUint32(pos + 24, f.data.length, true);
    dv.setUint16(pos + 28, f.name.length, true);
    dv.setUint16(pos + 30, 0, true);
    dv.setUint16(pos + 32, 0, true);
    dv.setUint16(pos + 34, 0, true);
    dv.setUint16(pos + 36, 0, true);
    dv.setUint32(pos + 38, 0, true);
    dv.setUint32(pos + 42, localOffset, true);
    pos += 46;
    buf.set(f.name, pos); pos += f.name.length;
  }

  // end of central directory
  dv.setUint32(pos, 0x06054b50, true);
  dv.setUint16(pos + 4, 0, true);
  dv.setUint16(pos + 6, 0, true);
  dv.setUint16(pos + 8, prepared.length, true);
  dv.setUint16(pos + 10, prepared.length, true);
  dv.setUint32(pos + 12, cdTotal, true);
  dv.setUint32(pos + 16, cdStart, true);
  dv.setUint16(pos + 20, 0, true);
  pos += 22;

  if (pos !== total) throw new Error(`ZIP 长度不一致 ${pos} != ${total}`);
  return new Blob([buf], { type: "application/zip" });
}

function makeCrcTable() {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
}
function crc32(table, data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
