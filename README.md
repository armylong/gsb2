# 车站设备检查表与图解（本地实际构建样例）

面向车站两块低配置平板的可交接样例：普通值守只读检查表，维修工按需打开高精度示意图，
用键盘在柜门图与走线图之间切换。全部流程在本地真实构建、真实浏览器中复核。

## 运行

```bash
npm install            # esbuild / typescript / playwright-core（驱动系统 Chrome）
npm run gen:diagrams   # 生成 manuals/diagrams/*.svg 图纸（确定性，可重复）
npm run build          # 生产构建 -> dist/b/v1/（图纸 -> dist/assets/img/，内容寻址）
npm run serve          # 静态服务器 http://127.0.0.1:4173（gzip、缓存头、访问日志）
npm run verify         # 一键复核：构建 v1/v2 + 真实浏览器检查 + 报告
```

复核报告写入 `logs/verify-report.txt`，访问日志在 `logs/access.log`（JSONL，
每条含时间、路径、状态、**实际传输字节**、压缩方式、Referer）。

## 与验收要求的对应

1. **独立打开与焦点恢复** — 检查表（`src/main.ts`）与图解程序（`src/diagram/viewer.ts`，
   独立 chunk）各自可单独使用；图解是**非模态**面板，打开期间检查表始终可勾选并显示
   `已检 n/m`。关闭（Esc/关闭按钮）或加载失败时，焦点恢复到本次触发它的按钮
   （`data-focus-key` 可复核），状态经 `role="status"` 播报。
2. **首屏 ≤ 90KB、无前置请求、不重复下载** — 构建脚本强制首屏 JS+CSS gzip ≤ 90KB
   （实测约 2.3KB）；`index.html` 不含任何 preload/prefetch；图解程序是动态 `import()`
   的 chunk、图纸只在打开时请求；所有带哈希资源发 `immutable` 缓存头，再次进入同一
   说明由浏览器缓存命中，不产生网络请求。
3. **两版构建并存** — 每版构建落在独立目录 `dist/b/<version>/`，图纸按内容哈希共享在
   `dist/assets/img/`：更换某张柜门图只有它换 URL，未变化的图解 URL 不变、缓存不丢；
   旧版页面继续读旧目录与共享图纸，两个窗口可同时各用一版。
4. **快速操作不被旧响应干扰** — 每次打开/切换/关闭推进会话令牌（`Session`），
   迟到的图片回调先验令牌再碰 DOM/焦点/按键；图纸盒按图纸宽高比预留
   （`aspect-ratio`），图出现时整页 CLS < 0.05。
5. **可复核** — `npm run verify` 用真实 Chrome 走完整流程：从访问日志核对首屏字节、
   用资源计时核对请求发起时机、断言焦点往返、用 `layout-shift` 观察器累计 CLS，
   并构建 v2 验证两版并存与未变化图纸的缓存复用。

## 目录

```
manuals/            说明数据（manuals.json）与图纸源（gen-diagrams.mjs 生成）
src/                检查表入口（main.ts）+ 图解程序（diagram/viewer.ts，按需 chunk）
build.mjs           版本化生产构建（内容哈希、manifest、90KB 预算检查）
server/serve.mjs    静态服务器（gzip、immutable/no-cache 缓存头、JSONL 访问日志）
verify/verify.mjs   真实浏览器复核（Playwright 驱动系统 Chrome）
dist/b/<ver>/       各版构建产物（index.html / manifest.json / 入口与 chunk）
dist/assets/img/    全版本共享的内容寻址图纸
logs/               访问日志与复核报告
```
