// 启动/重启本地服务, 并提供冷开用的全新浏览器上下文。
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..", "..");
const PORT = 8123;
const BASE = `http://127.0.0.1:${PORT}`;

let serverProc = null;

export function startServer() {
  if (serverProc) return;
  serverProc = spawn("python3", ["-I", path.join(REPO, "run.py"), "--port", String(PORT)], {
    cwd: REPO, stdio: ["ignore", "pipe", "pipe"],
  });
  serverProc.stdout.on("data", d => process.env.VERBOSE && process.stdout.write(d));
  serverProc.stderr.on("data", d => process.stderr.write(d));
}

export async function resetServer() {
  await fetch(`${BASE}/api/control/reset`, { method: "POST" });
}

export function stopServer() {
  if (serverProc) { serverProc.kill(); serverProc = null; }
}

let browser = null;
export async function launchBrowser() {
  if (!browser) browser = await chromium.launch({ headless: true });
  return browser;
}

// 冷开: 全新 context(无缓存), 可选 CPU 降速倍率(cdpHardwareConcurrency/4x)
export async function freshContext({ cpuThrottle = 1 } = {}) {
  const b = await launchBrowser();
  const ctx = await b.newContext({
    viewport: { width: 1600, height: 950 },
    cacheEnabled: false,
  });
  if (cpuThrottle > 1) {
    const session = await ctx.newCDPSession(await ctx.newPage());
    await session.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottle });
    await (await ctx.pages())[0].close();
  }
  return ctx;
}

export { BASE };
