# 真实 Chrome 验证报告（自动生成）

- 时间：2026-12-08T16:52:06.746Z
- 浏览器：Chrome/158.0.8127.108（/Applications/Google Chrome.app/Contents/MacOS/Google Chrome）
- 检查项：53，失败：0

## 1. 首屏请求（默认短单阅读版，未进入打印）

| 资源 | 类型 | 状态 | MIME | 大小(B) |
|---|---|---|---|---|
| `/` | Document | 200 | text/html | 9236 |
| `/assets/screen.css` | Stylesheet | 200 | text/css | 19542 |
| `/assets/data.js` | Script | 200 | text/javascript | 20214 |
| `/assets/app.js` | Script | 200 | text/javascript | 20310 |

## 2. 方案 A 点击「打印预览」后新增的资源（含字体被 CDP 延迟 1.6s）

| 资源 | 类型 | 状态 | MIME | 大小(B) | 点击后 ms |
|---|---|---|---|---|---|
| `/print/print.js` | Script | 200 | text/javascript | 15676 | 1 |
| `/print/print.css` | Stylesheet | 200 | text/css | 7218 | 4 |
| `/print/fonts/checksheet-print.woff2` | Font | 200 | font/woff2 | 193612 | 5 |

- 等待字体阶段采样文案：专用印刷字体｜等待专用字体就绪
- 连按打印按钮计数：3 次调用 window.print（spy 计数）

## 3. 两次实际纸面输出对照

| 项 | 方案 A（偶数点 + 王海涛） | 方案 B（3 的倍数点 + 李建国） |
|---|---|---|
| 单据号 | JC-20261209-Z4BZ | JC-20261209-QXYS |
| 预览/ PDF 页数 | 4 | 4 |
| 勾选数 | 30 | 20 |
| PDF 60 行无漏行 | true | true |
| 逐页编号顺序一致 | true | true |
| 表头重复次数 | 4 / 4 页 | 4 / 4 页 |
| 已核对 / 待核对 | 30 / 30 | 20 / 40 |
| 页码标记完整 | true | true |
| 每页核对计数匹配 | true | true |

### A 各页编号与核对分布
- 第 1 页：18 行，已核对 9，表头出现 1 次，页码标记 true
- 第 2 页：16 行，已核对 8，表头出现 1 次，页码标记 true
- 第 3 页：17 行，已核对 8，表头出现 1 次，页码标记 true
- 第 4 页：9 行，已核对 5，表头出现 1 次，页码标记 true

### B 各页编号与核对分布
- 第 1 页：18 行，已核对 6，表头出现 1 次，页码标记 true
- 第 2 页：16 行，已核对 5，表头出现 1 次，页码标记 true
- 第 3 页：17 行，已核对 6，表头出现 1 次，页码标记 true
- 第 4 页：9 行，已核对 3，表头出现 1 次，页码标记 true

## 4. 全部断言

| ✅ | 首屏仅加载读单必要资源(HTML+screen.css+data.js+app.js) | ["/","/assets/screen.css","/assets/data.js","/assets/app.js"] |
| ✅ | 首屏不请求任何 print/ 印刷资源 | [] |
| ✅ | 首屏 HTTP 请求全部成功 | [{"url":"/","type":"Document","status":200,"mime":"text/html","encodedLength":9236},{"url":"/assets/screen.css","type":"Stylesheet","status":200,"mime":"text/css","encodedLength":19542},{"url":"/assets/data.js","type":"S |
| ✅ | 屏幕长表渲染 60 行 | 60 |
| ✅ | A 方案勾选 30 个偶数点 | {"rows":60,"checkedNow":30,"toggled":30} |
| ✅ | A 准备过程捕获到字体等待阶段 | "专用印刷字体｜等待专用字体就绪" |
| ✅ | A 字体请求被人为延迟约 1.6s（真实 Fetch 拦截） |
| ✅ | A 连按 3 次打印按钮，window.print 被调用 3 次 | {"before":0,"after":3} |
| ✅ | A 预览模型为 60 个点位且分页覆盖 | [{"page":1,"n":18},{"page":2,"n":16},{"page":3,"n":17},{"page":4,"n":9}] |
| ✅ | A 每页都有重复表头数据（模型层 columns 渲染 thead） |
| ✅ | A 页头含校对人王海涛与进度 30/60 | "设备校对单 | 单据编号：JC-20261209-Z4BZ | A01 装配产线逐点校对长表 | 设备编号：LINE-A01 | 设备名称：A01 柔性装配产线 | 位置 / 工位：总装车间 · A 线 | 校对日期：2026-12-09 | 校对人：王海涛 | 本次勾选核对进度 | 30 / 60 项 | 50% | 纸面内容为打开预览时的快照" |
| ✅ | A 每页页脚页码正确 | ["A01 装配产线逐点校对长表 · LINE-A01\n第 1 页 / 共 4 页\n校对人签字：____________","A01 装配产线逐点校对长表 · LINE-A01\n第 2 页 / 共 4 页\n校对人签字：____________","A01 装配产线逐点校对长表 · LINE-A01\n第 3 页 / 共 4 页\n校对人签字：____________","A01 装配产线逐点校对长表 · LINE-A01\n第  |
| ✅ | A 三次连按后预览仍是同一份快照（token 不变、页数稳定） |
| ✅ | 进入打印时新增 print.js | ["/print/print.js","/print/print.css","/print/fonts/checksheet-print.woff2"] |
| ✅ | 进入打印时新增 print.css | ["/print/print.js","/print/print.css","/print/fonts/checksheet-print.woff2"] |
| ✅ | 进入打印时新增专用字体 woff2 | ["/print/print.js","/print/print.css","/print/fonts/checksheet-print.woff2"] |
| ✅ | 新增资源顺序为 模块 → 样式 → 字体 | {"js":0,"css":1,"font":2} |
| ✅ | 印刷资源全部 200 且 MIME 正确 | [{"u":"/print/print.js","s":200,"m":"text/javascript"},{"u":"/print/print.css","s":200,"m":"text/css"},{"u":"/print/fonts/checksheet-print.woff2","s":200,"m":"font/woff2"}] |
| ✅ | B 方案清空后勾选 20 个 3 的倍数点 | {"rows":60,"checkedNow":20,"toggled":20} |
| ✅ | B 与 A 是不同快照单据号 | {"a":"JC-20261209-Z4BZ","b":"JC-20261209-QXYS"} |
| ✅ | B 页头含校对人李建国与进度 20/60 | "设备校对单 | 单据编号：JC-20261209-QXYS | A01 装配产线逐点校对长表 | 设备编号：LINE-A01 | 设备名称：A01 柔性装配产线 | 位置 / 工位：总装车间 · A 线 | 校对日期：2026-12-09 | 校对人：李建国 | 本次勾选核对进度 | 20 / 60 项 | 33% | 纸面内容为打开预览时的快照" |
| ✅ | B 重开后分页仍覆盖 60 点 |
| ✅ | B 勾选分布与 A 不同（防止纸面沿用旧内容） |
| ✅ | B 第二次打开不重复下载 print.js/print.css/字体（缓存/已注入） | [] |
| ✅ | 短单(开机点检 7 项)预览模型包含 7 个条目、出纸 1 页 | {"pages":1,"codes":["s1","s2","s3","s4","s5","s6","s7"]} |
| ✅ | 中单(周度保养 16 项)模型包含 16 个条目且有分组带 | {"token":"ps_mxexstux_lan4","docNo":"ZB-20261209-LAN4","sheetId":"weekly","pageCount":1,"checked":16,"total":16} |
| ✅ | 中单页数 >= 1 | {"token":"ps_mxexstux_lan4","docNo":"ZB-20261209-LAN4","sheetId":"weekly","pageCount":1,"checked":16,"total":16} |
| ✅ | PDF A 实际页数 = 预览分页数 | {"pdf":4,"model":4} |
| ✅ | PDF A 60 个点位编号各出现一次、无漏行 |
| ✅ | PDF A 逐页编号顺序与预览分页模型完全一致 | [{"p":1,"n":18},{"p":2,"n":16},{"p":3,"n":17},{"p":4,"n":9}] |
| ✅ | PDF A 跨页表头「点位编号」每页重复 | {"header":4,"pages":4} |
| ✅ | PDF A 每页页码标记完整 |
| ✅ | PDF A 纸面已核对=30、待核对=30 | {"done":30,"todo":30} |
| ✅ | PDF A 每页核对计数与勾选分布一致 | [{"p":1,"done":9,"expect":9},{"p":2,"done":8,"expect":8},{"p":3,"done":8,"expect":8},{"p":4,"done":5,"expect":5}] |
| ✅ | PDF A 全文含王海涛与 A 单据号 | "JC-20261209-Z4BZ" |
| ✅ | PDF B 实际页数 = 预览分页数 | {"pdf":4,"model":4} |
| ✅ | PDF B 60 个点位编号各出现一次、无漏行 |
| ✅ | PDF B 逐页编号顺序与预览分页模型完全一致 | [{"p":1,"n":18},{"p":2,"n":16},{"p":3,"n":17},{"p":4,"n":9}] |
| ✅ | PDF B 跨页表头每页重复 | {"header":4,"pages":4} |
| ✅ | PDF B 每页页码标记完整 |
| ✅ | PDF B 纸面已核对=20、待核对=40 | {"done":20,"todo":40} |
| ✅ | PDF B 每页核对计数与勾选分布一致 | [{"p":1,"done":6,"expect":6},{"p":2,"done":5,"expect":5},{"p":3,"done":6,"expect":6},{"p":4,"done":3,"expect":3}] |
| ✅ | PDF B 全文含李建国与 B 单据号，且不含 A 的校对人 | "JC-20261209-QXYS" |
| ✅ | 两次纸面内容确实不同（核对标记数 30 vs 20） |
| ✅ | PDF A 首页文字右边界距页边 >= 8mm（无裁切/越界） | {"pageWidth":594.95996,"maxXMax":564.088012} |
| ✅ | PDF B 首页文字右边界距页边 >= 8mm（无裁切/越界） | {"pageWidth":594.95996,"maxXMax":564.091156} |
| ✅ | PDF short 生成成功且页数>=1 | {"pages":1} |
| ✅ | PDF short 含重复表头列名「校对项目」 |
| ✅ | PDF short 含页码标记 |
| ✅ | PDF medium 生成成功且页数>=1 | {"pages":1} |
| ✅ | PDF medium 含重复表头列名「校对项目」 |
| ✅ | PDF medium 含页码标记 |
| ✅ | 整个过程无未捕获页面错误/console error | [] |

## 5. 页面错误

无
