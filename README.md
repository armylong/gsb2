# 设备校对单 · 本地轻量版

一页式设备校对单：默认是为小桌面窗口优化的**屏幕阅读/勾选版**；需要夹到机器旁时，再进入**打印预览**出 A4 纸面（可直接打印或另存 PDF）。

核心设计：阅读版首屏只加载读单必需的 4 个资源；印刷规则、排版模块和专用字体全部在点击「打印预览」后才按需获取。预览准备有明确的分阶段等待提示，字体未就绪不会提前显示回退版面；每次打开预览都生成当次勾选内容的快照，关闭后修改再开、或连按打印，纸面都只对应那一次内容。

## 快速开始

无需构建、无第三方依赖。任选一种静态方式在仓库根目录启动：

```bash
# 方式一：自带的零依赖 Node 静态服务器（Node ≥ 22）
node tools/serve.mjs 8123
# 打开 http://127.0.0.1:8123/

# 方式二：Python 自带服务器
python3 -m http.server 8123
# 打开 http://127.0.0.1:8123/
```

也可以直接双击 `index.html` 用 Chrome 打开（脚本均为经典脚本、字体为相对路径，`file://` 下可用；但推荐用本地 HTTP 服务，便于完整复现请求瀑布与自动化验证）。

## 三张自带校对单

| 单据 | 长度 | 屏幕形态 | 印刷形态 |
|---|---|---|---|
| 开机点检 `startup` | 7 项 / 2 个分组 | 分组清单 + 勾选 | 1 页 A4，分组带 |
| 周度保养 `weekly` | 16 项 / 4 个分组 | 分组清单 + 勾选 | 1 页 A4，分组带 |
| 产线长表 `line-long` | 60 个校对点 / 6 个工位 | 粘性表头表格 + 每行勾选 | **4 页 A4 跨页长表**，每页重复表头、接续页码 |

每张单可编辑设备编号、设备名称、工位、校对日期、校对人；勾选状态与元信息保存在浏览器 `localStorage`（键 `calib-checksheet-v1`），刷新不丢。支持「全部勾选 / 清空勾选」和实时进度。

## 打印预览的行为约定

1. 点击右上角「打印预览」后，弹层先显示准备卡，四个阶段逐条反馈：
   排版模块 `print/print.js` → 印刷规则 `print/print.css` → 专用字体 `checksheet-print.woff2` → 按当前勾选分页排版。
2. 印刷资源与字体真正就绪、并按实测行高完成分页后，才渲染 A4 纸面并启用「打印 / 另存 PDF」；失败会标出阶段并提供「重新准备」。
3. 每张纸面的页头包含单据号、设备/日期/校对人以及「本次勾选核对进度 x/y」；页脚是 `第 X 页 / 共 N 页` 和签字栏；长表每一页都带完整列头（跨页重复表头）。
4. 每次打开预览都深拷贝当前数据生成快照（含唯一单据号），并用代数令牌让关闭前未完成的加载回调失效；`#print-stage` 每次整体重建。因此：
   - 连按「打印 / 另存 PDF」只是对同一份快照重复提交打印，不会追加旧页面；
   - 关闭预览、修改勾选、再次打开，看到的是新快照的纸面，不会残留上一次内容。

## 目录结构

```
index.html                     入口（屏幕外壳 + 预览弹层结构）
assets/
  screen.css                   屏幕阅读版样式（首屏加载）
  data.js                      三张校对单的唯一数据源（首屏加载）
  app.js                       屏幕渲染/勾选/持久化 + 打印编排与快照隔离
print/                         —— 进入打印功能时才获取的拆包资源 ——
  print.js                     懒加载排版模块：资源就绪等待、实测行高分页、纸面渲染/缩放/溢出自愈
  print.css                    A4 印刷规则、页头/页码/重复表头、@media print
  fonts/checksheet-print.woff2 专用印刷字体（Noto Sans SC 子集，约 189 KiB）
tools/
  serve.mjs                    零依赖本地静态服务器
  verify-chrome.mjs            真实 Chrome + CDP 验证（请求瀑布/延迟字体/两份 PDF 逐行核对）
  build-print-font.py          字体子集化构建脚本（可选，产物已提交）
evidence/                      本次真实 Chrome 验证的产物与报告（PDF/截图/JSON/报告）
VERIFICATION.md                需求第 5 条的验证过程与结论
```

## 真实 Chrome 验证

需要本机安装 Google Chrome（默认路径 `/Applications/Google Chrome.app/...`，可用 `CHROME_BIN` 覆盖），并安装 poppler 的 `pdftotext/pdfinfo`（macOS：`brew install poppler`）。

```bash
node tools/verify-chrome.mjs
# 或 npm run verify
```

脚本会自动：起静态服务 → 启动系统 Google Chrome（headless + CDP，独立临时 profile）→ 记录首屏请求 → 切到 60 行长表、按方案 A 勾选 30 个偶数点并把字体请求通过 Fetch 域延迟 1.6 s 演练等待态 → 连按 3 次打印按钮计数 → CDP 输出 `evidence/paper-run-a.pdf` → 关闭后改为方案 B（20 个 3 的倍数点 + 校对人变更）重开 → 输出 `paper-run-b.pdf`，另出短/中单冒烟 PDF → 用 `pdftotext` 逐页核对 60 个点位编号无漏行/错序、表头重复次数、页码、已核对/待核对计数与页头信息。共 53 项断言，全部通过时退出码 0。

最近一次运行的结论与数据见 [VERIFICATION.md](VERIFICATION.md) 与 [`evidence/verification-report.md`](evidence/verification-report.md)；原始请求与检查结果在 `evidence/network-requests.json`、`evidence/verification-results.json`。

## 重建专用字体（可选）

仓库内已带子集化后的 woff2，正常使用无需构建。如需从开源字体重新生成：

```bash
curl -L -o tmp/fontbuild/NotoSansSC-Regular.ttf \
  "https://github.com/google/fonts/raw/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf"
python3 -m venv tmp/fontenv && tmp/fontenv/bin/pip install fonttools brotli
tmp/fontenv/bin/python tools/build-print-font.py
```

构建脚本扫描 `index.html`、`assets/`、`print/` 中实际用字，将 Noto Sans SC（OFL）实例化 Regular 并子集为 `print/fonts/checksheet-print.woff2`。
