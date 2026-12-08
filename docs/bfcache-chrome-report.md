# Chrome 真实浏览器实验报告：浏览器后退时，页面是直接恢复还是模块重跑？

> 实验对象：本地「食材标签词典」（`site/index.html`，80 条词条，支持滚动 / 搜索 / 分类筛选 / 释义展开） → 独立「版式说明」页（`site/layout.html`，独立脚本 `layout.js`）→ 浏览器后退。

- 生成时间：2026-12-08T17:14:35.385Z
- 浏览器：真实 Google Chrome Chrome/158.0.8127.108（headless=new 模式，CDP 驱动）
- 运行环境：Node v22.23.5 / darwin arm64；Python 3 标准库服务器
- 服务器：bfcache 友好模式 `127.0.0.1:56946`（restore，HTML `no-cache`、资源 `max-age=3600`+ETag）；对照模式 `127.0.0.1:56947`（no-store，且 Chrome 加 `--disable-features=BackForwardCache`）
- 总体断言：**全部通过 ✅**

## 一、五个场景总览（同一种记录方式）

三个要求的访问类别由 `recorder.js` 同一套逻辑判定：`navigate`→首次进入；`reload`→普通重新加载；`pageshow.persisted=true`→浏览器直接恢复；另记录 `back_forward` 新文档→后退全量重载。

| 场景 | 访问类别 / 结果 | 释义代码执行 | 筛选+滚动恢复 | 返回后可继续 | 断言 |
|---|---|---|---|---|---|
| 场景 01 · 首次进入 | 首次进入 (navigate) | 首次 1 次 | —（初始操作） | ✅ cat=bean | ✅ 5 项 |
| 场景 02 · 普通重新加载 | 普通重新加载 (reload) | 1 → 2 | reload 后 y=430 | ✅ cat=bean | ✅ 7 项 |
| 场景 03 · 前进后后退（可直接恢复） | bfcache 直接恢复 (persisted) | 全程 1 次（后退后不增加） | 返回后 y=430，展开 1 条 | ✅ cat=bean | ✅ 10 项 |
| 场景 04 · 前进后后退（只能重载） | 后退 → 新文档重载 (back_forward) | 1 → 2（新文档再执行） | 返回后 y=430，展开 1 条 | ✅ cat=bean | ✅ 11 项 |
| 场景 05 · bfcache 恢复 + pageshow 重复初始化（对照开关） | bfcache 恢复 + pageshow 重复 init | 全程 1 次（后退后不增加） | 返回后 y=430，展开 1 条 | ✅ cat=bean | ✅ 14 项 |

## 二、对核心问题的直接回答

### 案例 A「能直接恢复」（场景 03，Chrome 默认 bfcache + 正常缓存头）
- 后退后 `pageshow.persisted=true`，文档实例仍是 `ebe4aa23`（pageViewId 不变）。
- 释义代码 `assets/dictionary.js` 的 `dict:module-exec` 全程只有 **1** 次、`dict:init(bootstrap)` 只有 **1** 次；后退后没有新增初始化。
- CDP 与服务器两侧都观察到：后退时刻**没有**对 `index.html` / `dictionary.js` / `ingredients.js` 等的新请求——页面是从 bfcache 原样还原的。
- 离开前状态（分类 `spice`、展开 `huajiao`、滚动 `430`）与返回后完全一致；返回后切换分类/展开词条仍正常。
- 断言 10/10 通过。

### 案例 B「只能重载」（场景 04：Chrome 加 --disable-features=BackForwardCache，服务器发 no-store）
- 后退后浏览器新建文档：新 pageView `6cbe17d8`（离开时为 `ec037d7d`），NavigationTiming `type=back_forward`，初始 `pageshow.persisted=false`。
- 释义代码在新文档中**又完整执行了一遍**：`dict:module-exec` 共 **2** 次、`dict:init(bootstrap)` 共 **2** 次，跨文档累计执行计数 `1 → 2`。这属于“重新加载正常发生的模块初始化”。
- 服务器在后退后实际收到 `GET /index.html?scenario=back-reload`（200，`Cache-Control: no-store`）与 `GET /assets/dictionary.js`（200）；CDP 同样抓到这两个请求。
- 页面靠 `sessionStorage` 中的状态补偿恢复了筛选/展开/滚动（y=430），返回后交互正常——说明两条返回路径用户都能接着用，但机制完全不同。
- 断言 11/11 通过。

### 三种访问与两类初始化如何被独立区分
1. **首次进入**（场景 01）：`recorder:boot.navType=navigate`、全新配置下 `firstEver=true`，只有一次 bootstrap 初始化。
2. **普通重新加载**（场景 02，CDP `Page.reload`）：新文档 `navType=reload`，模块正常重跑，服务器收到带 `If-None-Match` 的条件请求（304/200），状态从 sessionStorage 恢复。
3. **浏览器直接恢复**（场景 03）：没有新 boot；同一 pageView 内出现 `pageshow persisted=true`；模块不重跑。
4. **缓存恢复后的重复初始化**（场景 05，`?resumeReinit=1` 开关）：bfcache 恢复本身不重跑模块，但页面自己在 `pageshow` 钩子里又调了 `initDictionary('pageshow-resume')`——记录中表现为**同一 pageView、persisted pageshow 之后**多出一条 `dict:init trigger=pageshow-resume`，查看器会标红为「⚠ 恢复后重复初始化」。它与场景 04 那种“新文档 bootstrap 初始化”在事件字段、pageView、navType 上都能严格分开。

## 场景 03 · 前进后后退（可直接恢复）

- URL：`http://127.0.0.1:56946/index.html?scenario=back-restore`
- 结果：`bfcache-restored`；耗时 7835ms；CDP 事件 128 条；页面事件 21 条；归属服务器请求 22 条

### 断言明细
| 结果 | 断言 | 证据 |
|---|---|---|
| ✅ 通过 | 页面无 JS 错误 | CDP 与页面事件均无错误 |
| ✅ 通过 | 后退命中 bfcache 直接恢复 | outcome=bfcache-restored |
| ✅ 通过 | 恢复前后 pageViewId 不变（同一文档） | ebe4aa23 == ebe4aa23 |
| ✅ 通过 | 收到 pageshow persisted=true | persisted pageshow 1 次 |
| ✅ 通过 | 恢复后执行了状态核验（不重建） | dict:resume-verified 已记录 |
| ✅ 通过 | 释义模块全程只执行 1 次、bootstrap init 只 1 次 | module-exec=1，bootstrap init=1，pageshow-resume init=0 |
| ✅ 通过 | 后退后 CDP 无词典文档/脚本请求 | 后退后没有任何词典资源请求（bfcache 不发请求） |
| ✅ 通过 | 服务器后退后未收到词典资源请求 | 服务器侧同样零请求 |
| ✅ 通过 | 恢复后筛选/展开/滚动与离开时一致 | pre y=430 exp=huajiao；back y=430 exp=huajiao |
| ✅ 通过 | 返回后两种路径都能接着使用 | 继续操作 cat=bean, expanded=huajiao+doufu |

### 截图证据

![场景 03 · 前进后后退（可直接恢复） after-back](../run/lab/screenshots/03-back-restore-after-back.png)

![场景 03 · 前进后后退（可直接恢复） after-back-panel](../run/lab/screenshots/03-back-restore-after-back-panel.png)


### 前后跳转：请求对照（服务器 requests.jsonl 归因到本场景）
| 阶段 | 相对锚点 | 方法 | 路径 | 状态 | 响应 Cache-Control | 条件请求 |
|---|---|---|---|---|---|---|
| 去程/首次 | -4358ms | GET | /index.html?scenario=back-restore | 200 | no-cache |  |
| 去程/首次 | -4350ms | GET | /assets/ingredients.js | 200 | max-age=3600 |  |
| 去程/首次 | -4350ms | GET | /assets/dictionary.js | 200 | max-age=3600 |  |
| 去程/首次 | -4349ms | GET | /assets/recorder.js | 200 | max-age=3600 |  |
| 去程/首次 | -4349ms | GET | /assets/styles.css | 200 | max-age=3600 |  |
| 去程/首次 | -4296ms | GET | /favicon.ico | 204 | no-store |  |
| 去程/首次 | -1967ms | GET | /layout.html | 200 | no-cache |  |
| 去程/首次 | -1963ms | GET | /assets/layout.js | 200 | max-age=3600 |  |
| 去程/首次 | -1948ms | GET | /favicon.ico | 204 | no-store |  |
| 后退/重载 | +12ms | GET | /favicon.ico | 204 | no-store |  |

### 前后跳转：请求 + 页面事件 + 操作 合并时间线
| 相对时间 | 来源 | 内容 |
|---|---|---|
| +-66ms | 服务器请求 | GET /index.html?scenario=back-restore → 200 [no-cache] |
| +-58ms | 服务器请求 | GET /assets/ingredients.js → 200 [max-age=3600] |
| +-58ms | 服务器请求 | GET /assets/dictionary.js → 200 [max-age=3600] |
| +-57ms | 服务器请求 | GET /assets/recorder.js → 200 [max-age=3600] |
| +-57ms | 服务器请求 | GET /assets/styles.css → 200 [max-age=3600] |
| +-4ms | 服务器请求 | GET /favicon.ico → 204 [no-store] |
| +128ms | 页面事件 | recorder:boot　nav=navigate · firstEver=true |
| +128ms | 页面事件 | dict:module-exec　execTotal=1 · assets/dictionary.js |
| +128ms | 页面事件 | dict:init　trigger=bootstrap · nav=navigate |
| +128ms | 页面事件 | dict:state-restored　actualY=0(saved 0) · cat=all · expandedCount=0 · hadState=false |
| +128ms | 页面事件 | lifecycle:pageshow　persisted=false |
| +128ms | 页面事件 | dict:search　q="jiang" · resultCount=3 |
| +329ms | 操作步骤 | 真实输入搜索词 “jiang”（Input.insertText → input 事件 → 实时筛选） |
| +456ms | 页面事件 | dict:search　resultCount=80 |
| +725ms | 页面事件 | dict:filter-category　cat=spice |
| +826ms | 操作步骤 | 清空搜索，点击分类 chip「香辛调味」 |
| +949ms | 页面事件 | dict:toggle　expandedCount=1 · 词条=huajiao(花椒) |
| +1052ms | 操作步骤 | 展开词条「花椒」释义 |
| +1657ms | 操作步骤 | 滚动到 scrollY=430 并等待状态持久化 |
| +2321ms | 操作步骤 | 点击词条页导航链接 a[href="layout.html"]（真实跨页导航） |
| +2325ms | 服务器请求 | GET /layout.html → 200 [no-cache] |
| +2328ms | 页面事件 | lifecycle:pagehide　persisted=true |
| +2329ms | 服务器请求 | GET /assets/layout.js → 200 [max-age=3600] |
| +2343ms | 操作步骤 | 版式说明页就绪：pv-1f29dc72 |
| +2344ms | 服务器请求 | GET /favicon.ico → 204 [no-store] |
| +2465ms | 页面事件 | recorder:boot　nav=navigate · firstEver=false |
| +2465ms | 页面事件 | layout:module-exec　assets/layout.js |
| +2465ms | 页面事件 | layout:init　trigger=bootstrap |
| +2465ms | 页面事件 | lifecycle:pageshow　persisted=false |
| +2769ms | 页面事件 | layout:toc-click |
| +3650ms | 操作步骤 | 在版式页滚动并点击目录「色彩令牌」（独立脚本 layout.js 的 scroll-spy） |
| +4292ms | 操作步骤 | 点击版式页 #back-to-dict → layout.js 调 history.back()（等同浏览器后退） |
| +4302ms | 页面事件 | layout:back-button-click |
| +4303ms | 操作步骤 | 后退落定判定：bfcache-restored（pv 相同=true，restoreCount=1，navType=navigate） |
| +4303ms | 页面事件 | lifecycle:pagehide　persisted=true |
| +4304ms | 服务器请求 | GET /favicon.ico → 204 [no-store] |
| +4421ms | 页面事件 | lifecycle:pageshow　persisted=true |
| +4421ms | 页面事件 | dict:resume-verified　scrollY=430 · cat=spice · expandedCount=1 |
| +6701ms | 页面事件 | dict:filter-category　cat=bean |
| +6925ms | 页面事件 | dict:toggle　expandedCount=2 · 词条=doufu(豆腐) |
| +7583ms | 操作步骤 | 返回后继续操作：切到「豆制品」、展开「豆腐」、滚动 260 |

## 场景 04 · 前进后后退（只能重载）

- URL：`http://127.0.0.1:56947/index.html?scenario=back-reload&bfcache=off`
- 结果：`full-reload`；耗时 8226ms；CDP 事件 168 条；页面事件 24 条；归属服务器请求 29 条
- Chrome 附加参数：`--disable-features=BackForwardCache`

### 断言明细
| 结果 | 断言 | 证据 |
|---|---|---|
| ✅ 通过 | 页面无 JS 错误 | CDP 与页面事件均无错误 |
| ✅ 通过 | 后退未命中 bfcache、新建文档重载 | outcome=full-reload |
| ✅ 通过 | 后退后是全新 pageViewId | ec037d7d → 6cbe17d8 |
| ✅ 通过 | 新文档导航类型为 back_forward | snapshot.navType=back_forward，boot.navType=back_forward |
| ✅ 通过 | 新文档初始 pageshow.persisted=false | persisted=false |
| ✅ 通过 | 释义代码在新文档中再次执行（共 2 次 module-exec / 2 次 bootstrap init） | module-exec=2，bootstrap init=2，execTotal 1→2 |
| ✅ 通过 | CDP 观察到后退重新请求文档与 dictionary.js | 文档: 200(net)；dictionary.js: 200 |
| ✅ 通过 | 服务器收到后退文档与释义脚本请求（200） | 文档 200（Cache-Control: no-store）；dictionary.js 200 |
| ✅ 通过 | 对照服务器对文档下发 no-store | resp Cache-Control=no-store |
| ✅ 通过 | 重载后靠 sessionStorage 恢复筛选/展开/滚动 | pre y=430 exp=huajiao；back y=430 exp=huajiao |
| ✅ 通过 | 重载返回后可继续操作 | cat=bean, doufu 展开=true |

### 截图证据

![场景 04 · 前进后后退（只能重载） after-back](../run/lab/screenshots/04-back-reload-after-back.png)

![场景 04 · 前进后后退（只能重载） after-back-panel](../run/lab/screenshots/04-back-reload-after-back-panel.png)


### 前后跳转：请求对照（服务器 requests.jsonl 归因到本场景）
| 阶段 | 相对锚点 | 方法 | 路径 | 状态 | 响应 Cache-Control | 条件请求 |
|---|---|---|---|---|---|---|
| 去程/首次 | -4542ms | GET | /index.html?scenario=back-reload&bfcache=off | 200 | no-store |  |
| 去程/首次 | -4535ms | GET | /assets/ingredients.js | 200 | no-store |  |
| 去程/首次 | -4535ms | GET | /assets/recorder.js | 200 | no-store |  |
| 去程/首次 | -4535ms | GET | /assets/dictionary.js | 200 | no-store |  |
| 去程/首次 | -4534ms | GET | /assets/styles.css | 200 | no-store |  |
| 去程/首次 | -4490ms | GET | /favicon.ico | 204 | no-store |  |
| 去程/首次 | -2149ms | GET | /layout.html | 200 | no-store |  |
| 去程/首次 | -2145ms | GET | /assets/recorder.js | 200 | no-store |  |
| 去程/首次 | -2145ms | GET | /assets/styles.css | 200 | no-store |  |
| 去程/首次 | -2145ms | GET | /assets/layout.js | 200 | no-store |  |
| 去程/首次 | -2129ms | GET | /favicon.ico | 204 | no-store |  |
| 后退/重载 | +5ms | GET | /index.html?scenario=back-reload&bfcache=off | 200 | no-store |  |
| 后退/重载 | +11ms | GET | /assets/styles.css | 200 | no-store |  |
| 后退/重载 | +11ms | GET | /assets/ingredients.js | 200 | no-store |  |
| 后退/重载 | +12ms | GET | /assets/dictionary.js | 200 | no-store |  |
| 后退/重载 | +12ms | GET | /assets/recorder.js | 200 | no-store |  |
| 后退/重载 | +22ms | GET | /favicon.ico | 204 | no-store |  |

### 前后跳转：请求 + 页面事件 + 操作 合并时间线
| 相对时间 | 来源 | 内容 |
|---|---|---|
| +-55ms | 服务器请求 | GET /index.html?scenario=back-reload&bfcache=off → 200 [no-store] |
| +-48ms | 服务器请求 | GET /assets/ingredients.js → 200 [no-store] |
| +-48ms | 服务器请求 | GET /assets/recorder.js → 200 [no-store] |
| +-48ms | 服务器请求 | GET /assets/dictionary.js → 200 [no-store] |
| +-47ms | 服务器请求 | GET /assets/styles.css → 200 [no-store] |
| +-3ms | 服务器请求 | GET /favicon.ico → 204 [no-store] |
| +151ms | 页面事件 | recorder:boot　nav=navigate · firstEver=true |
| +151ms | 页面事件 | dict:module-exec　execTotal=1 · assets/dictionary.js |
| +151ms | 页面事件 | dict:init　trigger=bootstrap · nav=navigate |
| +151ms | 页面事件 | dict:state-restored　actualY=0(saved 0) · cat=all · expandedCount=0 · hadState=false |
| +151ms | 页面事件 | lifecycle:pageshow　persisted=false |
| +151ms | 页面事件 | dict:search　q="jiang" · resultCount=3 |
| +354ms | 操作步骤 | 真实输入搜索词 “jiang”（Input.insertText → input 事件 → 实时筛选） |
| +481ms | 页面事件 | dict:search　resultCount=80 |
| +749ms | 页面事件 | dict:filter-category　cat=spice |
| +851ms | 操作步骤 | 清空搜索，点击分类 chip「香辛调味」 |
| +977ms | 页面事件 | dict:toggle　expandedCount=1 · 词条=huajiao(花椒) |
| +1076ms | 操作步骤 | 展开词条「花椒」释义 |
| +1681ms | 操作步骤 | 滚动到 scrollY=430 并等待状态持久化 |
| +2334ms | 操作步骤 | 点击词条页导航链接 a[href="layout.html"]（真实跨页导航） |
| +2338ms | 服务器请求 | GET /layout.html → 200 [no-store] |
| +2340ms | 页面事件 | lifecycle:pagehide　persisted=false |
| +2342ms | 服务器请求 | GET /assets/recorder.js → 200 [no-store] |
| +2342ms | 服务器请求 | GET /assets/styles.css → 200 [no-store] |
| +2342ms | 服务器请求 | GET /assets/layout.js → 200 [no-store] |
| +2358ms | 服务器请求 | GET /favicon.ico → 204 [no-store] |
| +2477ms | 页面事件 | recorder:boot　nav=navigate · firstEver=false |
| +2477ms | 页面事件 | layout:module-exec　assets/layout.js |
| +2477ms | 页面事件 | layout:init　trigger=bootstrap |
| +2477ms | 页面事件 | lifecycle:pageshow　persisted=false |
| +2548ms | 操作步骤 | 版式说明页就绪：pv-90206820 |
| +2976ms | 页面事件 | layout:toc-click |
| +3856ms | 操作步骤 | 在版式页滚动并点击目录「色彩令牌」（独立脚本 layout.js 的 scroll-spy） |
| +4487ms | 操作步骤 | 点击版式页 #back-to-dict → layout.js 调 history.back()（等同浏览器后退） |
| +4492ms | 服务器请求 | GET /index.html?scenario=back-reload&bfcache=off → 200 [no-store] |
| +4495ms | 页面事件 | layout:back-button-click |
| +4495ms | 页面事件 | lifecycle:pagehide　persisted=false |
| +4498ms | 服务器请求 | GET /assets/styles.css → 200 [no-store] |
| +4498ms | 服务器请求 | GET /assets/ingredients.js → 200 [no-store] |
| +4499ms | 服务器请求 | GET /assets/dictionary.js → 200 [no-store] |
| +4499ms | 服务器请求 | GET /assets/recorder.js → 200 [no-store] |
| +4509ms | 服务器请求 | GET /favicon.ico → 204 [no-store] |
| +4635ms | 页面事件 | recorder:boot　nav=back_forward · firstEver=false |
| +4635ms | 页面事件 | dict:module-exec　execTotal=2 · assets/dictionary.js |
| +4635ms | 页面事件 | dict:init　trigger=bootstrap · nav=back_forward |
| +4635ms | 页面事件 | lifecycle:pageshow　persisted=false |
| +4635ms | 页面事件 | dict:state-restored　actualY=430(saved 430) · cat=spice · expandedCount=1 · hadState=true |
| +4705ms | 操作步骤 | 后退落定判定：full-reload（pv 相同=false，restoreCount=0，navType=back_forward） |
| +7099ms | 页面事件 | dict:filter-category　cat=bean |
| +7324ms | 页面事件 | dict:toggle　expandedCount=2 · 词条=doufu(豆腐) |
| +7977ms | 操作步骤 | 返回后继续操作：切到「豆制品」、展开「豆腐」、滚动 260 |

## 场景 02 · 普通重新加载

- URL：`http://127.0.0.1:56946/index.html?scenario=reload`
- 结果：`reload`；耗时 6004ms；CDP 事件 117 条；页面事件 17 条；归属服务器请求 17 条

### 断言明细
| 结果 | 断言 | 证据 |
|---|---|---|
| ✅ 通过 | 页面无 JS 错误 | CDP 与页面事件均无错误 |
| ✅ 通过 | 重载文档 NavigationTiming.type=reload | snapshot.navType=reload, boot.navType=reload |
| ✅ 通过 | 重载产生新 pageViewId | 12d529f3 → 3645df19 |
| ✅ 通过 | 重载后筛选/展开/滚动恢复 | pre={cat:spice,exp:huajiao,y:430} post={cat:spice,exp:huajiao,y:430} |
| ✅ 通过 | 释义代码跨文档累计执行 +1 | execTotal 1 → 2 |
| ✅ 通过 | 重载时服务器收到词典文档请求 | GET /index.html → 200 |
| ✅ 通过 | 重载恢复后可继续操作 | cat=bean, doufu 展开事件=true |

### 截图证据

![场景 02 · 普通重新加载 02-after-reload](../run/lab/screenshots/02-reload-02-after-reload.png)

![场景 02 · 普通重新加载 02-after-reload-panel](../run/lab/screenshots/02-reload-02-after-reload-panel.png)


### 页面事件序列
| 文档内 +ms | 类型 | 关键数据 | pageView |
|---|---|---|---|
| 91 | recorder:boot | nav=navigate · firstEver=true | 12d529f3 |
| 91 | dict:module-exec | execTotal=1 · assets/dictionary.js | 12d529f3 |
| 91 | dict:init | trigger=bootstrap · nav=navigate | 12d529f3 |
| 127 | dict:state-restored | actualY=0(saved 0) · cat=all · expandedCount=0 · hadState=false | 12d529f3 |
| 131 | lifecycle:pageshow | persisted=false | 12d529f3 |
| 290 | dict:search | q="jiang" · resultCount=3 | 12d529f3 |
| 616 | dict:search | resultCount=80 | 12d529f3 |
| 887 | dict:filter-category | cat=spice | 12d529f3 |
| 1112 | dict:toggle | expandedCount=1 · 词条=huajiao(花椒) | 12d529f3 |
| 2589 | lifecycle:pagehide | persisted=false | 12d529f3 |
| 7 | recorder:boot | nav=reload · firstEver=false | 3645df19 |
| 7 | dict:module-exec | execTotal=2 · assets/dictionary.js | 3645df19 |
| 7 | dict:init | trigger=bootstrap · nav=reload | 3645df19 |
| 11 | lifecycle:pageshow | persisted=false | 3645df19 |
| 24 | dict:state-restored | actualY=430(saved 430) · cat=spice · expandedCount=1 · hadState=true | 3645df19 |
| 2266 | dict:filter-category | cat=bean | 3645df19 |
| 2490 | dict:toggle | expandedCount=2 · 词条=doufu(豆腐) | 3645df19 |

### 服务器请求
| 阶段 | 相对锚点 | 方法 | 路径 | 状态 | 响应 Cache-Control | 条件请求 |
|---|---|---|---|---|---|---|
| 去程/首次 | -2507ms | GET | /index.html?scenario=reload | 200 | no-cache |  |
| 去程/首次 | -2501ms | GET | /assets/recorder.js | 200 | max-age=3600 |  |
| 去程/首次 | -2501ms | GET | /assets/styles.css | 200 | max-age=3600 |  |
| 去程/首次 | -2501ms | GET | /assets/ingredients.js | 200 | max-age=3600 |  |
| 去程/首次 | -2501ms | GET | /assets/dictionary.js | 200 | max-age=3600 |  |
| 去程/首次 | -2443ms | GET | /favicon.ico | 204 | no-store |  |
| 后退/重载 | +4ms | GET | /index.html?scenario=reload | 304 | no-cache | If-None-Match |
| 后退/重载 | +20ms | GET | /favicon.ico | 204 | no-store |  |

## 场景 01 · 首次进入

- URL：`http://127.0.0.1:56946/index.html?scenario=first`
- 结果：`first`；耗时 3590ms；CDP 事件 44 条；页面事件 11 条；归属服务器请求 12 条

### 断言明细
| 结果 | 断言 | 证据 |
|---|---|---|
| ✅ 通过 | 页面无 JS 错误 | CDP 与页面事件均无错误 |
| ✅ 通过 | 首次进入判定为 navigate | boot.navType=navigate |
| ✅ 通过 | 全新 Chrome 配置 → firstEver=true | firstEver=true |
| ✅ 通过 | 筛选/展开/滚动操作生效 | {"cat":"spice","expanded":["huajiao"],"scrollY":430} |
| ✅ 通过 | 操作后界面可继续交互 | {"cat":"bean","expanded":["huajiao","doufu"]} |

### 截图证据

![场景 01 · 首次进入 01-interacted](../run/lab/screenshots/01-first-01-interacted.png)


### 页面事件序列
| 文档内 +ms | 类型 | 关键数据 | pageView |
|---|---|---|---|
| 92 | recorder:boot | nav=navigate · firstEver=true | 0451a931 |
| 92 | dict:module-exec | execTotal=1 · assets/dictionary.js | 0451a931 |
| 93 | dict:init | trigger=bootstrap · nav=navigate | 0451a931 |
| 130 | dict:state-restored | actualY=0(saved 0) · cat=all · expandedCount=0 · hadState=false | 0451a931 |
| 133 | lifecycle:pageshow | persisted=false | 0451a931 |
| 178 | dict:search | q="jiang" · resultCount=3 | 0451a931 |
| 505 | dict:search | resultCount=80 | 0451a931 |
| 775 | dict:filter-category | cat=spice | 0451a931 |
| 1002 | dict:toggle | expandedCount=1 · 词条=huajiao(花椒) | 0451a931 |
| 2505 | dict:filter-category | cat=bean | 0451a931 |
| 2730 | dict:toggle | expandedCount=2 · 词条=doufu(豆腐) | 0451a931 |

### 服务器请求
| 阶段 | 相对锚点 | 方法 | 路径 | 状态 | 响应 Cache-Control | 条件请求 |
|---|---|---|---|---|---|---|
| 去程/首次 | -93ms | GET | /index.html?scenario=first | 200 | no-cache |  |
| 去程/首次 | -87ms | GET | /assets/styles.css | 200 | max-age=3600 |  |
| 去程/首次 | -86ms | GET | /assets/recorder.js | 200 | max-age=3600 |  |
| 去程/首次 | -86ms | GET | /assets/dictionary.js | 200 | max-age=3600 |  |
| 去程/首次 | -86ms | GET | /assets/ingredients.js | 200 | max-age=3600 |  |
| 去程/首次 | -34ms | GET | /favicon.ico | 204 | no-store |  |

## 场景 05 · bfcache 恢复 + pageshow 重复初始化（对照开关）

- URL：`http://127.0.0.1:56946/index.html?scenario=back-dupinit&resumeReinit=1`
- 结果：`bfcache-restored`；耗时 7834ms；CDP 事件 131 条；页面事件 23 条；归属服务器请求 22 条

### 断言明细
| 结果 | 断言 | 证据 |
|---|---|---|
| ✅ 通过 | 页面无 JS 错误 | CDP 与页面事件均无错误 |
| ✅ 通过 | 后退命中 bfcache 直接恢复 | outcome=bfcache-restored |
| ✅ 通过 | 恢复前后 pageViewId 不变（同一文档） | 7cd8f0c3 == 7cd8f0c3 |
| ✅ 通过 | 收到 pageshow persisted=true | persisted pageshow 1 次 |
| ✅ 通过 | 恢复后执行了状态核验（不重建） | dict:resume-verified 已记录 |
| ✅ 通过 | 释义模块全程只执行 1 次、bootstrap init 只 1 次 | module-exec=1，bootstrap init=1，pageshow-resume init=1 |
| ✅ 通过 | 后退后 CDP 无词典文档/脚本请求 | 后退后没有任何词典资源请求（bfcache 不发请求） |
| ✅ 通过 | 服务器后退后未收到词典资源请求 | 服务器侧同样零请求 |
| ✅ 通过 | 恢复后筛选/展开/滚动与离开时一致 | pre y=430 exp=huajiao；back y=430 exp=huajiao |
| ✅ 通过 | 返回后两种路径都能接着使用 | 继续操作 cat=bean, expanded=huajiao+doufu |
| ✅ 通过 | resumeReinit 钩子在恢复后再次调用 init | recInitCounts={"bootstrap":1,"pageshow-resume":1}，pageshow-resume 事件=1 |
| ✅ 通过 | 重复初始化发生在 persisted pageshow 之后（同文档） | resumeInit.pv=7cd8f0c3，恢复事件 pv=7cd8f0c3 |
| ✅ 通过 | 文档加载时的 bootstrap 初始化仍只有 1 次 | bootstrap init=1 |
| ✅ 通过 | 即使触发重复 init，状态仍与离开时一致 | y 430→430，exp huajiao→huajiao |

### 页面事件序列
| 文档内 +ms | 类型 | 关键数据 | pageView |
|---|---|---|---|
| 113 | recorder:boot | nav=navigate · firstEver=true | 7cd8f0c3 |
| 116 | dict:module-exec | execTotal=1 · assets/dictionary.js | 7cd8f0c3 |
| 116 | dict:init | trigger=bootstrap · nav=navigate | 7cd8f0c3 |
| 135 | lifecycle:pageshow | persisted=false | 7cd8f0c3 |
| 136 | dict:state-restored | actualY=0(saved 0) · cat=all · expandedCount=0 · hadState=false | 7cd8f0c3 |
| 146 | dict:search | q="jiang" · resultCount=3 | 7cd8f0c3 |
| 474 | dict:search | resultCount=80 | 7cd8f0c3 |
| 745 | dict:filter-category | cat=spice | 7cd8f0c3 |
| 970 | dict:toggle | expandedCount=1 · 词条=huajiao(花椒) | 7cd8f0c3 |
| 2461 | lifecycle:pagehide | persisted=true | 7cd8f0c3 |
| 8 | recorder:boot | nav=navigate · firstEver=false | ace177cb |
| 8 | layout:module-exec | assets/layout.js | ace177cb |
| 9 | layout:init | trigger=bootstrap | ace177cb |
| 16 | lifecycle:pageshow | persisted=false | ace177cb |
| 329 | layout:toc-click |  | ace177cb |
| 1969 | layout:back-button-click |  | ace177cb |
| 4429 | lifecycle:pageshow | persisted=true | 7cd8f0c3 |
| 4429 | dict:resume-verified | scrollY=430 · cat=spice · expandedCount=1 | 7cd8f0c3 |
| 4429 | dict:resume-reinit-hook | reason=resumeReinit=1 | 7cd8f0c3 |
| 4429 | dict:init | trigger=pageshow-resume · nav=navigate | 7cd8f0c3 |
| 1974 | lifecycle:pagehide | persisted=true | ace177cb |
| 6701 | dict:filter-category | cat=bean | 7cd8f0c3 |
| 6924 | dict:toggle | expandedCount=2 · 词条=doufu(豆腐) | 7cd8f0c3 |

### 服务器请求
| 阶段 | 相对锚点 | 方法 | 路径 | 状态 | 响应 Cache-Control | 条件请求 |
|---|---|---|---|---|---|---|
| 去程/首次 | -4343ms | GET | /index.html?scenario=back-dupinit&resumeReinit=1 | 200 | no-cache |  |
| 去程/首次 | -4336ms | GET | /assets/styles.css | 200 | max-age=3600 |  |
| 去程/首次 | -4335ms | GET | /assets/ingredients.js | 200 | max-age=3600 |  |
| 去程/首次 | -4335ms | GET | /assets/recorder.js | 200 | max-age=3600 |  |
| 去程/首次 | -4335ms | GET | /assets/dictionary.js | 200 | max-age=3600 |  |
| 去程/首次 | -4278ms | GET | /favicon.ico | 204 | no-store |  |
| 去程/首次 | -1965ms | GET | /layout.html | 200 | no-cache |  |
| 去程/首次 | -1962ms | GET | /assets/layout.js | 200 | max-age=3600 |  |
| 去程/首次 | -1943ms | GET | /favicon.ico | 204 | no-store |  |
| 后退/重载 | +9ms | GET | /favicon.ico | 204 | no-store |  |

## 六、如何复现与查看按访问记录

### 一键自动化（本报告就是这样生成的）
```bash
node tools/run-chrome-lab.mjs                # headless 真实 Chrome，约 2-4 分钟
node tools/run-chrome-lab.mjs --headed      # 弹出真实 Chrome 窗口观看全过程
node tools/run-chrome-lab.mjs --chrome "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```
产物：
- `run/lab/restore/events.jsonl` / `requests.jsonl`：bfcache 友好服务器的页面事件与请求；
- `run/lab/reload/events.jsonl` / `requests.jsonl`：no-store + 禁 bfcache 对照服务器；
- `run/lab/cdp/<场景>.json`：CDP 全量网络/控制台时间线与状态快照；
- `run/lab/screenshots/*.png`：每个场景的操作前/返回后/面板截图；
- `run/lab/lab-summary.json`：全部断言的结构化结果。

### 手动验证（三种访问都能亲手触发）
```bash
python3 server.py --port 8123   # 默认 restore 模式
# 浏览器打开 http://127.0.0.1:8123/index.html
# 1) 输入 jiang / 点「香辛调味」/ 展开花椒 / 滚到中部 → 记录首次进入
# 2) F5（或 Cmd+R）→ 记录普通重新加载，筛选与滚动自动恢复
# 3) 点「版式说明」→ 读一会儿 → 点「← 返回词典」→ 看右下角面板：
#    出现 lifecycle:pageshow persisted=true 且没有新的 dict:module-exec = bfcache 恢复
# 4) 打开 http://127.0.0.1:8123/logs.html 按 pageView 查看所有访问与初始化分类
```
两个页面也可以直接用 `file://` 双击打开（经典脚本无模块 CORS 问题）：界面功能完整，事件先存浏览器 localStorage 环形缓冲；若 8123 服务器在运行，事件同时上报。

### Chrome 158 行为实测注记（探针阶段，同一台机器）
在 Chrome/158.0.8127.108 / headless=new 下用最小页面实测后退行为：

| 配置 | 后退结果 | 证据 |
|---|---|---|
| 普通页面（无特殊头/监听） | ✅ bfcache 恢复 | pageshow persisted=true，同 docId，后退无 Document 请求 |
| 响应头 Cache-Control: no-store | ✅ 仍 bfcache 恢复 | 同上；新版 Chrome 已不因 no-store 阻断主文档 bfcache |
| 注册 unload 空监听 | ✅ 仍 bfcache 恢复 | Chrome 158 中该监听不再阻断（unload 正在退场） |
| 注册 beforeunload 空监听（含 preventDefault 探针） | ✅ 仍 bfcache 恢复 | headless 下未弹出对话框且正常恢复 |
| 启动参数 --disable-features=BackForwardCache | ❌ 全量重载 | 新 script-exec，navType=back_forward，persisted=false，文档重新请求 |
| 启动参数 --disable-back-forward-cache | ❌ 全量重载 | 同上 |

因此本实验的「只能重载」案例采用**浏览器级关闭 bfcache + 服务器 no-store** 的组合稳定复现，这与企业策略、部分 WebView、旧版 Chrome 或显式禁用缓存场景下的真实表现一致；报告中的事件/请求对照不依赖任何假设，全部来自真实运行记录。

---
*本报告由 `tools/report.mjs` 根据当次真实运行的 JSONL/CDP 数据生成；若重跑实验，本文件会被覆盖更新。*
