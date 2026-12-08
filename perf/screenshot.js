#!/usr/bin/env node
/* 视觉对比截图: 默认静态页 / 放大镜打开态 / 对照版打开态(可见占位节点推挤) */
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveChrome } from "./lib/chrome.js";
import { startServer } from "./lib/server.js";
import { sleep } from "./lib/scenarios.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const stamp = process.argv[2] || new Date().toISOString().replace(/[:.]/g, "-");
const dir = path.join(__dirname, "reports", stamp, "visual");
fs.mkdirSync(dir, { recursive: true });

const server = await startServer(REPO_ROOT);
const browser = await chromium.launch({ executablePath: resolveChrome(), headless: true });

for (const v of [
  { id: "good", url: "/version-good/index.html" },
  { id: "bad", url: "/version-bad/index.html" },
]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(server.base + v.url, { waitUntil: "networkidle" });
  await sleep(300);
  await page.screenshot({ path: path.join(dir, `${v.id}-1-closed.png`) });

  const box = await page.locator("#zoom-beetle").boundingBox();
  const px = box.x + box.width * 0.34;
  const py = box.y + box.height * 0.55;
  await page.mouse.move(px, py);
  await page.mouse.down();
  await sleep(650); // 等高清加载
  await page.screenshot({ path: path.join(dir, `${v.id}-2-open.png`) });
  // 移动中的一帧
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.4, { steps: 8 });
  await sleep(300);
  await page.screenshot({ path: path.join(dir, `${v.id}-3-moving.png`) });
  await page.mouse.up();
  await sleep(300);
  await page.screenshot({ path: path.join(dir, `${v.id}-4-after-close.png`) });
  await page.close();
}

await browser.close();
await server.stop();
console.log("视觉截图目录:", dir);
