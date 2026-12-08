// 定位本机 Chrome for Testing(Playwright 缓存) 或系统 Chrome
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function resolveChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const cacheRoot = path.join(os.homedir(), "Library/Caches/ms-playwright");
  if (fs.existsSync(cacheRoot)) {
    const cands = fs
      .readdirSync(cacheRoot)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .map((d) =>
        path.join(
          cacheRoot,
          d,
          "chrome-mac-arm64",
          "Google Chrome for Testing.app",
          "Contents",
          "MacOS",
          "Google Chrome for Testing"
        )
      )
      .filter((p) => fs.existsSync(p));
    if (cands.length) return cands[cands.length - 1];
  }
  const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (fs.existsSync(systemChrome)) return systemChrome;
  throw new Error("找不到 Chrome, 可设置 CHROME_PATH 环境变量指定可执行文件");
}
