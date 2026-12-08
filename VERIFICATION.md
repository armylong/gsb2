# 真实 Chrome 验证报告（需求第 5 条）

- 验证时间：2026-12-09（本机时区；脚本内 UTC 时间戳 2026-12-08T16:52Z）
- 浏览器：**本机真实 Google Chrome 158.0.8127.108**（`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，headless=new + CDP，独立临时 user-data-dir，非 Playwright 捆绑 Chromium）
- 运行方式：`node tools/verify-chrome.mjs`（零依赖，Node v22.23.5 内置 WebSocket 直连 CDP；PDF 文本核对用 poppler `pdftotext/pdfinfo`）
- 结果：**53 项断言全部通过，进程退出码 0，全程无未捕获页面错误 / console error**
- 机器生成的逐项断言与原始 JSON：[`evidence/verification-report.md`](evidence/verification-report.md)、[`evidence/verification-results.json`](evidence/verification-results.json)、[`evidence/network-requests.json`](evidence/network-requests.json)

## 1. 首屏请求：只有读单必要资源

打开 `http://127.0.0.1:<port>/`（默认「开机点检」阅读版，视口 1280×860），CDP Network 域记录到的全部 HTTP 请求：

| 请求 | 类型 | 状态 | MIME | 传输大小 |
|---|---|---|---|---|
| `/` | Document | 200 | text/html | 9 236 B |
| `/assets/screen.css` | Stylesheet | 200 | text/css | 19 542 B |
| `/assets/data.js` | Script | 200 | text/javascript | 20 214 B |
| `/assets/app.js` | Script | 200 | text/javascript | 20 310 B |

另有一个 `data:image/svg+xml` 内联 favicon（不产生网络请求）。**首屏没有任何 `/print/` 资源**：`print.css`、`print.js`、`checksheet-print.woff2` 均未请求。截图见 [`evidence/01-first-screen-default.png`](evidence/01-first-screen-default.png)，长表屏幕渲染见 [`evidence/02-screen-long-table.png`](evidence/02-screen-long-table.png)（60 行全部渲染）。

## 2. 进入打印功能时新增的资源

切到 60 行「产线长表」，勾选方案 A（偶数点 JC-002…JC-060 共 30 项，校对人填「王海涛」，日期 2026-12-09），点击「打印预览」。脚本同时用 CDP Fetch 域把 `checksheet-print.woff2` 的请求人为挂起 1.6 s 再放行，以真实演练「字体还没就绪」的路径。点击后新增请求（顺序即拆包加载顺序）：

| 新增请求 | 类型 | 状态 | MIME | 大小 | 相对点击时刻 |
|---|---|---|---|---|---|
| `/print/print.js` | Script | 200 | text/javascript | 15 676 B | +1 ms |
| `/print/print.css` | Stylesheet | 200 | text/css | 7 218 B | +4 ms |
| `/print/fonts/checksheet-print.woff2` | Font | 200 | font/woff2 | 193 612 B（约 189 KiB 子集字体） | +5 ms 发起，被延迟 1.6 s |

等待期间采样到阶段文案 `专用印刷字体｜等待专用字体就绪`，四个阶段灯依次为「排版模块 已加载 → 印刷规则 print.css 已应用 → 专用印刷字体 等待就绪（转圈）→ 分页排版待执行」，并在字体 doing 瞬间截图 [`evidence/03-preview-preparing-a.png`](evidence/03-preview-preparing-a.png)。预览在字体就绪、分页完成后才标记 `data-ready=true` 并显示纸面（[`evidence/04-preview-ready-a.png`](evidence/04-preview-ready-a.png)）。

关闭预览、改勾选为方案 B（清空后勾选 3 的倍数点 JC-003…JC-060 共 20 项，校对人改「李建国」）、再次打开：**第二次打开没有重新下载 print.js / print.css / woff2**（模块与样式在页面生命周期内缓存、CSS 只注入一次、字体 Promise 复用），但纸面按新快照整体重建。

## 3. 两次实际纸面输出对照（CDP `Page.printToPDF`，真实 Chrome 打印管线）

两份 PDF 均为标准 A4（`pdfinfo`：594.96 × 841.92 pt）、各 4 页，由 `@page { size:A4; margin:0 }` 与每页一张 210×297 mm `.sheet` 保证纸面与预览分页一一对应。

| 对照项 | 方案 A：偶数点 + 王海涛 | 方案 B：3 的倍数点 + 李建国 |
|---|---|---|
| PDF 文件 | [`evidence/paper-run-a.pdf`](evidence/paper-run-a.pdf) | [`evidence/paper-run-b.pdf`](evidence/paper-run-b.pdf) |
| 当次快照单据号 | `JC-20261209-Z4BZ` | `JC-20261209-QXYS`（与 A 不同） |
| 勾选 / 总数 | 30 / 60（页头 50%） | 20 / 60（页头 33%） |
| PDF 页数 = 预览分页数 | 4 = 4 | 4 = 4 |
| 60 个点位编号各出现一次、无漏行 | ✅（JC-001…JC-060） | ✅ |
| 逐页编号顺序与预览分页模型完全一致 | ✅ | ✅ |
| 跨页表头「点位编号」出现次数 | 4 次（每页 1 次） | 4 次（每页 1 次） |
| 页脚 `第 X 页 / 共 4 页` | 4/4 页完整 | 4/4 页完整 |
| 纸面「已核对」/「待核对」文字计数 | 30 / 30 | 20 / 40 |
| 每页核对计数与该页勾选分布一致 | ✅（9+8+8+5=30） | ✅（6+5+6+3=20） |
| 页头含本次校对人/单据号，且 B 不含 A 的校对人 | ✅ 王海涛 / Z4BZ | ✅ 李建国 / QXYS，全文无「王海涛」 |

逐页行分布（`pdftotext -layout` 提取后正则核对）：

- **A**：第 1 页 JC-001–018（已核 9）｜第 2 页 JC-019–034（已核 8）｜第 3 页 JC-035–051（已核 8）｜第 4 页 JC-052–060（已核 5）。
- **B**：第 1 页 JC-001–018（已核 6）｜第 2 页 JC-019–034（已核 5）｜第 3 页 JC-035–051（已核 6）｜第 4 页 JC-052–060（已核 3）。

PDF 页面渲染图（100 dpi）：[`page-a-1.png`](evidence/page-a-1.png) … [`page-a-4.png`](evidence/page-a-4.png)、[`page-b-1.png`](evidence/page-b-1.png) … [`page-b-4.png`](evidence/page-b-4.png)。我逐页目检确认：表头在每个印刷页重复、页码连续、勾选行有青色 `✓ 已核对` 标记与浅底、未勾行为 `□ 待核对`、末页 JC-060 无缺失、页脚签字栏在位。

快照隔离的另外两个动作断言：

- **连按打印**：在打印按钮上连续 `click()` 3 次，安装的 `window.print` spy 计数为 0→3；期间预览快照 token 与页数不变，不存在向纸面追加页面的路径（`#print-stage` 每次打开整体重建）。
- **关闭后修改再开**：A 预览关闭（弹层 hidden、stage 清空、代数令牌 +1 使旧回调失效）→ 清空并改勾 B、改校对人 → 重开得到全新单据号与内容；两份 PDF 的差异（校对人、单据号、30 vs 20 标记数、勾选行集合）证明看到的纸面只包含当前那次内容。

短单 / 中单冒烟：[`paper-short.pdf`](evidence/paper-short.pdf)（开机点检 7 项全选，1 页，单据 `KJ-20261209-NU5S`）、[`paper-medium.pdf`](evidence/paper-medium.pdf)（周度保养 16 项 + 4 分组带全选，1 页，单据 `ZB-20261209-LAN4`），均含表头列名与页码标记；预览截图 `06-preview-ready-short.png`、`06-preview-ready-medium.png`。

几何复核（对最终 PDF 第 1 页做像素竖线扫描 + `pdftotext -bbox`）：表格左右边线位于 31.7 pt 与 562.6 pt（A4 宽 594.96 pt，对应 11 mm 页边与 210 mm 纸宽），所有文字最大右边界 564.09 pt，距页边约 30.9 pt（≥ 8 mm 安全断言），无裁切、无越界。

## 验证过程中真实发现并修复的问题

1. **长表屏幕视图整块丢失（严重，验证首轮即抓到）**：`assets/app.js` 的 `renderTableView` 页脚拼接写成 `'…（' + sheet.columns.length - 1 + ' 列）'`。`+/-` 同优先级左结合，`大段 HTML 字符串 - 1` 把此前已拼接的整张表格 HTML 强转为 `NaN` 并丢弃，`innerHTML` 最终只剩 `NaN 列）…` 页脚尾巴，自动化找到 0 个表格行、勾选脚本无法操作。已改为先算 `columnCount` 变量再拼接；修复后 60 行正常渲染、30/20 勾选模式全部生效。
2. **核对列偏窄、标记压线**：初版长表核对列 14 mm，固定布局后实际约 14.7 mm，「方框 + 已核对」略宽于单元格，PDF 中标记越过表格右边线约 2 pt（内容未丢失）。已把三张单的核对列统一调到 19 mm 并重排列宽、压缩标记尺寸；复测核对列实际 20.0 mm，标记完整落在格内。
3. **偏差列 `nowrap` 导致长值溢出**：`允许偏差` 列初版禁止换行，`准确率 100%`、`功能 100%` 等长值会贴近/越过列线。已移除该列 `nowrap` 允许按词换行；分页由实测行高重新贪心排版（长表仍为 4 页，行分布变为 18/16/17/9），脚本的页数与逐页计数断言同步通过。

## 如何复现

```bash
# 依赖：Node ≥ 22、本机 Google Chrome、poppler（pdftotext/pdfinfo）
cd tasks/49010/repo          # 或本仓库根目录
node tools/verify-chrome.mjs # 退出码 0 即 53 项断言全过
```

脚本使用随机端口起内置静态服务、用独立 profile 启动系统 Chrome，产物覆盖写入 `evidence/`；可用 `CHROME_BIN=/path/to/Chrome node tools/verify-chrome.mjs` 指定浏览器。日常手动体验：`node tools/serve.mjs 8123` 后用 Chrome 打开 <http://127.0.0.1:8123/>。
