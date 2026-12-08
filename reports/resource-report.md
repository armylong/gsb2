# 植物志静态站 · 按需资源真实浏览器检查报告

> 本报告由 `scripts/check.mjs` 驱动 **真实 Chromium** 执行首次访问、深链接刷新与功能交互后生成。
> 每条网络请求均记录**完整地址、归属功能、资源角色、HTTP 状态与是否通过**。

## 1. 检查元信息

| 项 | 值 |
|---|---|
| 生成时间 | 2026/12/9 01:43:23（2026-12-08T17:43:23.774Z） |
| 运行环境 | Node v22.23.5 |
| 浏览器 | 159.0.8154.6 |
| 检查命令 | `npm run verify` |
| 报告口径 | 场景数 19；请求记录 304 条；未通过请求 2 条 |
| 总体结论 | ✅ 好版本两种挂载全部通过；损坏样例的错误路径已被精确定位（详见 broken-diagnosis.md）

## 2. 目标总览

| 目标 | 挂载位置 | 入口 | 场景结论 | 请求数 | 未通过请求 | 目标结论 |
|---|---|---|---|---:|---:|---|
| good-root | `/` | `http://127.0.0.1:8788/` | G1-home-first-visit:通过；G2-category-deeplink-refresh:通过；G3-diagram-on-demand:通过；G4-diagram-standalone-refresh:通过；G5-measure-on-demand:通过；G6-measure-standalone-refresh:通过；G7-cross-category-navigation:通过 | 135 | 0 | ✅ 全部通过 |
| good-sub | `/flora/` | `http://127.0.0.1:8789/flora/` | G1-home-first-visit:通过；G2-category-deeplink-refresh:通过；G3-diagram-on-demand:通过；G4-diagram-standalone-refresh:通过；G5-measure-on-demand:通过；G6-measure-standalone-refresh:通过；G7-cross-category-navigation:通过 | 135 | 0 | ✅ 全部通过 |
| broken-sub | `/archive/flora/` | `http://127.0.0.1:8790/archive/flora/` | B1-broken-home-ok:通过；B2-broken-category-deeplink-ok:通过；B3-broken-diagram-wrong-path:已定位；B4-broken-measure-wrong-path:已定位；B5-broken-standalone-contrast:通过 | 34 | 2 | 🔎 损坏已按预期定位 |

**通过判定口径**：请求成功（HTTP 2xx/3xx 或缓存命中）**且**其 URL 路径以该目标的构建挂载前缀 `base` 开头。
子目录挂载下，任何落到源根路径（缺少 `/flora/`、`/archive/flora/` 前缀）的请求都会被标为 ❌，即使服务器上恰好存在同名资源。
浏览器对同一 URL 的重复图片请求做合并时可能产生 `net::ERR_ABORTED` 记录；若同名 URL 在本目标内另有 2xx 且前缀正确的请求，该行标为 ⚠️ 重复中止（不计为失败），但仍完整保留在明细表中。

## 3. 损坏样例诊断摘要

完整证据链见 [`broken-diagnosis.md`](./broken-diagnosis.md)。共定位 2 条错误访问路径：

- **图解（diagram 按需脚本）**：http://127.0.0.1:8790/archive/flora/categories/fern/ → 点击「贯众(fern-01) 行的「查看图解」按钮」→ 请求 `http://127.0.0.1:8790/assets/js/diagram.js` → HTTP 404；正确地址应为 `http://127.0.0.1:8790/archive/flora/assets/js/diagram.js`（对照探活 200）。
- **测量工具（measure 按需脚本）**：http://127.0.0.1:8790/archive/flora/categories/fern/ → 点击「贯众(fern-01) 行的「测量工具」按钮」→ 请求 `http://127.0.0.1:8790/assets/js/measure.js` → HTTP 404；正确地址应为 `http://127.0.0.1:8790/archive/flora/assets/js/measure.js`（对照探活 200）。

## 4. 分目标请求明细

## 目标 good-root · 好版本（办公室根目录部署）

- 挂载类型：好版本
- 服务源：`http://127.0.0.1:8788`
- 挂载前缀（构建 base）：`/`
- 入口地址：`http://127.0.0.1:8788/`
- 目标结论：**✅ 全部通过**

### 按需资源校对清单（脚本 / 样式 / 辅助数据 / 深链接入口）

| 资源 | 校对结果 | 首次通过的场景 | 实际完整地址 | 状态 |
|---|---|---|---|---:|
| 基础样式 assets/css/base.css（首屏） | ✅ 已找到且通过 | G1-home-first-visit | `http://127.0.0.1:8788/assets/css/base.css` | 200 |
| 全站脚本 assets/js/app.js（首屏） | ✅ 已找到且通过 | G1-home-first-visit | `http://127.0.0.1:8788/assets/js/app.js` | 200 |
| 基路径运行时 assets/js/base.js | ✅ 已找到且通过 | G1-home-first-visit | `http://127.0.0.1:8788/assets/js/base.js` | 200 |
| 图解按需脚本 assets/js/diagram.js | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8788/assets/js/diagram.js` | 200 |
| 共享绘图 chunk assets/js/diagram-render.js | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 200 |
| 图解按需样式 assets/css/diagram.css | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8788/assets/css/diagram.css` | 200 |
| 共享绘图样式 assets/css/diagram-art.css（图解与测量共用） | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 200 |
| 图解辅助数据 assets/data/diagrams.json | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8788/assets/data/diagrams.json` | 200 |
| 例图独立深链接入口 diagram-page.js | ✅ 已找到且通过 | G4-diagram-standalone-refresh | `http://127.0.0.1:8788/assets/js/diagram-page.js` | 200 |
| 测量按需脚本 assets/js/measure.js | ✅ 已找到且通过 | G5-measure-on-demand | `http://127.0.0.1:8788/assets/js/measure.js` | 200 |
| 测量按需样式 assets/css/tool.css | ✅ 已找到且通过 | G5-measure-on-demand | `http://127.0.0.1:8788/assets/css/tool.css` | 200 |
| 测量辅助数据 measure-presets.json | ✅ 已找到且通过 | G5-measure-on-demand | `http://127.0.0.1:8788/assets/data/measure-presets.json` | 200 |
| 测量独立深链接入口 measure-page.js | ✅ 已找到且通过 | G6-measure-standalone-refresh | `http://127.0.0.1:8788/assets/js/measure-page.js` | 200 |
| 目录辅助数据 assets/data/flora.json | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8788/assets/data/flora.json` | 200 |

### 场景结果总览

| 场景 | 结论 | 断言通过 | 捕获请求 | 截图 |
|---|---|---:|---:|---|
| G1-home-first-visit · 首次访问首页（根/子挂载） | ✅ 通过 | 4/4 | 8 | [截图](shots/good-root-G1-home-first-visit-home.png) |
| G2-category-deeplink-refresh · 分类深链接直达并直接刷新 | ✅ 通过 | 4/4 | 10 | [截图](shots/good-root-G2-category-deeplink-refresh-category-fern.png) |
| G3-diagram-on-demand · 点击「查看图解」：按需脚本/样式/数据加载与标注交互 | ✅ 通过 | 9/9 | 6 | [截图](shots/good-root-G3-diagram-on-demand-diagram-open.png) |
| G4-diagram-standalone-refresh · 例图独立页深链接直达/刷新与浏览器返回 | ✅ 通过 | 8/8 | 40 | [截图](shots/good-root-G4-diagram-standalone-refresh-diagram-standalone.png) |
| G5-measure-on-demand · 测量工具按需加载、真实点击两点测距与比例尺切换 | ✅ 通过 | 12/12 | 12 | [截图](shots/good-root-G5-measure-on-demand-measure-result.png) |
| G6-measure-standalone-refresh · 测量工具独立页深链接直达/刷新 | ✅ 通过 | 5/5 | 27 | [截图](shots/good-root-G6-measure-standalone-refresh-measure-standalone.png) |
| G7-cross-category-navigation · 跨分类导航、兰科/苔藓深链接与浏览器返回 | ✅ 通过 | 5/5 | 32 | [截图](shots/good-root-G7-cross-category-navigation-moss-diagram.png) |

### 场景 G1-home-first-visit：首次访问首页（根/子挂载）

结论：✅ 通过

断言：
- ✅ **页面标题包含「秦岭植物志」** — 秦岭植物志 · 本地发布样例 · 分类深链接 / 图解 / 测量工具
- ✅ **首页渲染 4 张分类卡片** — cards=4
- ✅ **导航含首页 + 4 分类共 5 个深链接** — nav=5
- ✅ **首页构建基线徽章与目标挂载前缀一致** — badge="/" expected=/

![G1-home-first-visit 截图](shots/good-root-G1-home-first-visit-home.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 1 | GET | `http://127.0.0.1:8788/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 2 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 3 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 4 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 5 | GET | `http://127.0.0.1:8788/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 6 | GET | `http://127.0.0.1:8788/assets/img/conifer.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 7 | GET | `http://127.0.0.1:8788/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 8 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 G2-category-deeplink-refresh：分类深链接直达并直接刷新

结论：✅ 通过

断言：
- ✅ **深链接 URL 保持为分类目录地址** — page.url=http://127.0.0.1:8788/categories/fern/
- ✅ **分类页标题为「蕨类植物门」** — 蕨类植物门
- ✅ **分类下有 3 个标本行** — rows=3
- ✅ **导航高亮当前分类 fern** — active=1

![G2-category-deeplink-refresh 截图](shots/good-root-G2-category-deeplink-refresh-category-fern.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 9 | GET | `http://127.0.0.1:8788/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 10 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 11 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 12 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 13 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 14 | GET | `http://127.0.0.1:8788/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 15 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 16 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 17 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 18 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 G3-diagram-on-demand：点击「查看图解」：按需脚本/样式/数据加载与标注交互

结论：✅ 通过

断言：
- ✅ **图解 SVG 渲染出 3 组标注** — groups=3 labels=3
- ✅ **diagram.js 按需脚本 请求成功且前缀正确** — http://127.0.0.1:8788/assets/js/diagram.js → 200
- ✅ **diagram-art.css 共享绘图样式 请求成功且前缀正确** — http://127.0.0.1:8788/assets/css/diagram-art.css → 200
- ✅ **diagram.css 按需样式 请求成功且前缀正确** — http://127.0.0.1:8788/assets/css/diagram.css → 200
- ✅ **diagrams.json 辅助数据 请求成功且前缀正确** — http://127.0.0.1:8788/assets/data/diagrams.json → 200
- ✅ **flora.json 目录数据 请求成功且前缀正确** — http://127.0.0.1:8788/assets/data/flora.json → 200
- ✅ **本场景所有请求均通过（无 404/前缀错误）**
- ✅ **点击「隐藏标注」后 SVG 进入 labels-off 状态** — labelsOff=true text=显示标注
- ✅ **点击标注列表项高亮对应图上标注组** — highlighted=1

![G3-diagram-on-demand 截图](shots/good-root-G3-diagram-on-demand-diagram-open.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 19 | GET | `http://127.0.0.1:8788/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 20 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 21 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 22 | GET | `http://127.0.0.1:8788/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 23 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 24 | GET | `http://127.0.0.1:8788/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |

### 场景 G4-diagram-standalone-refresh：例图独立页深链接直达/刷新与浏览器返回

结论：✅ 通过

断言：
- ✅ **刷新独立深链接后图解仍然渲染（无错误面板）** — errors=0 annos=3
- ✅ **独立页入口 diagram-page.js 在深链接刷新时正确找到** — http://127.0.0.1:8788/assets/js/diagram-page.js → 200
- ✅ **base.js 相对导入 在深链接刷新时正确找到** — http://127.0.0.1:8788/assets/js/base.js → 200
- ✅ **动态加载 diagram.js 在深链接刷新时正确找到** — http://127.0.0.1:8788/assets/js/diagram.js → 200
- ✅ **diagram.css 在深链接刷新时正确找到** — http://127.0.0.1:8788/assets/css/diagram.css → 200
- ✅ **diagrams.json 在深链接刷新时正确找到** — http://127.0.0.1:8788/assets/data/diagrams.json → 200
- ✅ **独立页「返回分类」链接回到蕨类分类页**
- ✅ **浏览器后退后例图独立页仍可用**

![G4-diagram-standalone-refresh 截图](shots/good-root-G4-diagram-standalone-refresh-diagram-standalone.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 25 | GET | `http://127.0.0.1:8788/categories/fern/diagram.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 26 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 27 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 28 | GET | `http://127.0.0.1:8788/assets/js/diagram-page.js` | 图解功能 | 例图独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 29 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 30 | GET | `http://127.0.0.1:8788/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 31 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 32 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 33 | GET | `http://127.0.0.1:8788/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 34 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 35 | GET | `http://127.0.0.1:8788/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |
| 36 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 37 | GET | `http://127.0.0.1:8788/categories/fern/diagram.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 38 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 39 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 40 | GET | `http://127.0.0.1:8788/assets/js/diagram-page.js` | 图解功能 | 例图独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 41 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 42 | GET | `http://127.0.0.1:8788/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 43 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 44 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 45 | GET | `http://127.0.0.1:8788/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 46 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 47 | GET | `http://127.0.0.1:8788/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |
| 48 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 49 | GET | `http://127.0.0.1:8788/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 50 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 51 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 52 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 53 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 54 | GET | `http://127.0.0.1:8788/categories/fern/diagram.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 55 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 56 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 57 | GET | `http://127.0.0.1:8788/assets/js/diagram-page.js` | 图解功能 | 例图独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 58 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 59 | GET | `http://127.0.0.1:8788/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 60 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 61 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 62 | GET | `http://127.0.0.1:8788/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 63 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 64 | GET | `http://127.0.0.1:8788/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |

### 场景 G5-measure-on-demand：测量工具按需加载、真实点击两点测距与比例尺切换

结论：✅ 通过

断言：
- ✅ **比例尺预设来自 measure-presets.json（3 个选项）** — options=3
- ✅ **measure.js 按需脚本 请求成功且前缀正确** — http://127.0.0.1:8788/assets/js/measure.js → 200
- ✅ **diagram-render.js 共享 chunk 请求成功且前缀正确** — http://127.0.0.1:8788/assets/js/diagram-render.js → 200
- ✅ **diagram-art.css 共享绘图样式 请求成功且前缀正确** — http://127.0.0.1:8788/assets/css/diagram-art.css → 200
- ✅ **tool.css 按需样式 请求成功且前缀正确** — http://127.0.0.1:8788/assets/css/tool.css → 200
- ✅ **measure-presets.json 辅助数据 请求成功且前缀正确** — http://127.0.0.1:8788/assets/data/measure-presets.json → 200
- ✅ **测量场景所有请求均通过**
- ✅ **测量底图 SVG 有可见尺寸** — {"x":234,"y":260.65625,"width":552.703125,"height":386.890625}
- ✅ **两点测距结果约为 2.00 cm（默认 100 单位/cm，图上距离≈200 单位）** — cm=2
- ✅ **SVG 上绘制了测量线与长度标签** — lines=1 tag=2.00 cm
- ✅ **切换「叶片特写比例」后读数重算为约 3.33 cm** — cm=3.33
- ✅ **清除测量后结果复位、测量线移除** — result=— lines=0

![G5-measure-on-demand 截图](shots/good-root-G5-measure-on-demand-measure-result.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 65 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 66 | GET | `http://127.0.0.1:8788/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 67 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 68 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 69 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 70 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 71 | GET | `http://127.0.0.1:8788/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 72 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 73 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 74 | GET | `http://127.0.0.1:8788/assets/css/tool.css` | 测量工具 | 按需样式 tool.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 75 | GET | `http://127.0.0.1:8788/assets/data/measure-presets.json` | 测量工具 | 辅助数据 measure-presets.json（比例尺） | fetch | 200 | ✔ | ✅ 通过 |
| 76 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |

### 场景 G6-measure-standalone-refresh：测量工具独立页深链接直达/刷新

结论：✅ 通过

断言：
- ✅ **刷新测量独立深链接后工具就绪且无错误** — errors=0 options=3
- ✅ **measure-page.js 在测量深链接刷新时正确找到** — http://127.0.0.1:8788/assets/js/measure-page.js → 200
- ✅ **measure.js 在测量深链接刷新时正确找到** — http://127.0.0.1:8788/assets/js/measure.js → 200
- ✅ **tool.css 在测量深链接刷新时正确找到** — http://127.0.0.1:8788/assets/css/tool.css → 200
- ✅ **measure-presets.json 在测量深链接刷新时正确找到** — http://127.0.0.1:8788/assets/data/measure-presets.json → 200

![G6-measure-standalone-refresh 截图](shots/good-root-G6-measure-standalone-refresh-measure-standalone.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 77 | GET | `http://127.0.0.1:8788/categories/fern/measure.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 78 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 79 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 80 | GET | `http://127.0.0.1:8788/assets/js/measure-page.js` | 测量工具 | 测量独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 81 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 82 | GET | `http://127.0.0.1:8788/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 83 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 84 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 85 | GET | `http://127.0.0.1:8788/assets/css/tool.css` | 测量工具 | 按需样式 tool.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 86 | GET | `http://127.0.0.1:8788/assets/data/measure-presets.json` | 测量工具 | 辅助数据 measure-presets.json（比例尺） | fetch | 200 | ✔ | ✅ 通过 |
| 87 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 88 | GET | `http://127.0.0.1:8788/categories/fern/measure.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 89 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 90 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 91 | GET | `http://127.0.0.1:8788/assets/js/measure-page.js` | 测量工具 | 测量独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 92 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 93 | GET | `http://127.0.0.1:8788/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 94 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 95 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 96 | GET | `http://127.0.0.1:8788/assets/css/tool.css` | 测量工具 | 按需样式 tool.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 97 | GET | `http://127.0.0.1:8788/assets/data/measure-presets.json` | 测量工具 | 辅助数据 measure-presets.json（比例尺） | fetch | 200 | ✔ | ✅ 通过 |
| 98 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 99 | GET | `http://127.0.0.1:8788/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 100 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 101 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 102 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 103 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 G7-cross-category-navigation：跨分类导航、兰科/苔藓深链接与浏览器返回

结论：✅ 通过

断言：
- ✅ **导航到苔藓分类深链接** — 苔藓植物门 rows=3
- ✅ **苔藓标本图解按 spec=moss-01 取到对应数据（葫芦藓）** — 葫芦藓 · 孢蒴与蒴柄
- ✅ **点击品牌回到首页** — http://127.0.0.1:8788/
- ✅ **首页卡片进入兰科分类深链接**
- ✅ **浏览器后退回到首页且卡片可用**

![G7-cross-category-navigation 截图](shots/good-root-G7-cross-category-navigation-moss-diagram.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 104 | GET | `http://127.0.0.1:8788/categories/moss/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 105 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 106 | GET | `http://127.0.0.1:8788/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 107 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 108 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 109 | GET | `http://127.0.0.1:8788/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 110 | GET | `http://127.0.0.1:8788/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 111 | GET | `http://127.0.0.1:8788/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 112 | GET | `http://127.0.0.1:8788/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 113 | GET | `http://127.0.0.1:8788/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 114 | GET | `http://127.0.0.1:8788/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |
| 115 | GET | `http://127.0.0.1:8788/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 116 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 117 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 118 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 119 | GET | `http://127.0.0.1:8788/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 120 | GET | `http://127.0.0.1:8788/assets/img/conifer.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 121 | GET | `http://127.0.0.1:8788/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 122 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 123 | GET | `http://127.0.0.1:8788/categories/orchid/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 124 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 125 | GET | `http://127.0.0.1:8788/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 126 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 127 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 128 | GET | `http://127.0.0.1:8788/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 129 | GET | `http://127.0.0.1:8788/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 130 | GET | `http://127.0.0.1:8788/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 131 | GET | `http://127.0.0.1:8788/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 132 | GET | `http://127.0.0.1:8788/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 133 | GET | `http://127.0.0.1:8788/assets/img/conifer.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 134 | GET | `http://127.0.0.1:8788/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 135 | GET | `http://127.0.0.1:8788/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

---

## 目标 good-sub · 好版本（档案网站一层子目录部署）

- 挂载类型：好版本
- 服务源：`http://127.0.0.1:8789`
- 挂载前缀（构建 base）：`/flora/`
- 入口地址：`http://127.0.0.1:8789/flora/`
- 目标结论：**✅ 全部通过**

### 按需资源校对清单（脚本 / 样式 / 辅助数据 / 深链接入口）

| 资源 | 校对结果 | 首次通过的场景 | 实际完整地址 | 状态 |
|---|---|---|---|---:|
| 基础样式 assets/css/base.css（首屏） | ✅ 已找到且通过 | G1-home-first-visit | `http://127.0.0.1:8789/flora/assets/css/base.css` | 200 |
| 全站脚本 assets/js/app.js（首屏） | ✅ 已找到且通过 | G1-home-first-visit | `http://127.0.0.1:8789/flora/assets/js/app.js` | 200 |
| 基路径运行时 assets/js/base.js | ✅ 已找到且通过 | G1-home-first-visit | `http://127.0.0.1:8789/flora/assets/js/base.js` | 200 |
| 图解按需脚本 assets/js/diagram.js | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8789/flora/assets/js/diagram.js` | 200 |
| 共享绘图 chunk assets/js/diagram-render.js | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 200 |
| 图解按需样式 assets/css/diagram.css | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8789/flora/assets/css/diagram.css` | 200 |
| 共享绘图样式 assets/css/diagram-art.css（图解与测量共用） | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 200 |
| 图解辅助数据 assets/data/diagrams.json | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 200 |
| 例图独立深链接入口 diagram-page.js | ✅ 已找到且通过 | G4-diagram-standalone-refresh | `http://127.0.0.1:8789/flora/assets/js/diagram-page.js` | 200 |
| 测量按需脚本 assets/js/measure.js | ✅ 已找到且通过 | G5-measure-on-demand | `http://127.0.0.1:8789/flora/assets/js/measure.js` | 200 |
| 测量按需样式 assets/css/tool.css | ✅ 已找到且通过 | G5-measure-on-demand | `http://127.0.0.1:8789/flora/assets/css/tool.css` | 200 |
| 测量辅助数据 measure-presets.json | ✅ 已找到且通过 | G5-measure-on-demand | `http://127.0.0.1:8789/flora/assets/data/measure-presets.json` | 200 |
| 测量独立深链接入口 measure-page.js | ✅ 已找到且通过 | G6-measure-standalone-refresh | `http://127.0.0.1:8789/flora/assets/js/measure-page.js` | 200 |
| 目录辅助数据 assets/data/flora.json | ✅ 已找到且通过 | G3-diagram-on-demand | `http://127.0.0.1:8789/flora/assets/data/flora.json` | 200 |

### 场景结果总览

| 场景 | 结论 | 断言通过 | 捕获请求 | 截图 |
|---|---|---:|---:|---|
| G1-home-first-visit · 首次访问首页（根/子挂载） | ✅ 通过 | 4/4 | 8 | [截图](shots/good-sub-G1-home-first-visit-home.png) |
| G2-category-deeplink-refresh · 分类深链接直达并直接刷新 | ✅ 通过 | 4/4 | 10 | [截图](shots/good-sub-G2-category-deeplink-refresh-category-fern.png) |
| G3-diagram-on-demand · 点击「查看图解」：按需脚本/样式/数据加载与标注交互 | ✅ 通过 | 9/9 | 6 | [截图](shots/good-sub-G3-diagram-on-demand-diagram-open.png) |
| G4-diagram-standalone-refresh · 例图独立页深链接直达/刷新与浏览器返回 | ✅ 通过 | 8/8 | 40 | [截图](shots/good-sub-G4-diagram-standalone-refresh-diagram-standalone.png) |
| G5-measure-on-demand · 测量工具按需加载、真实点击两点测距与比例尺切换 | ✅ 通过 | 12/12 | 12 | [截图](shots/good-sub-G5-measure-on-demand-measure-result.png) |
| G6-measure-standalone-refresh · 测量工具独立页深链接直达/刷新 | ✅ 通过 | 5/5 | 27 | [截图](shots/good-sub-G6-measure-standalone-refresh-measure-standalone.png) |
| G7-cross-category-navigation · 跨分类导航、兰科/苔藓深链接与浏览器返回 | ✅ 通过 | 5/5 | 32 | [截图](shots/good-sub-G7-cross-category-navigation-moss-diagram.png) |

### 场景 G1-home-first-visit：首次访问首页（根/子挂载）

结论：✅ 通过

断言：
- ✅ **页面标题包含「秦岭植物志」** — 秦岭植物志 · 本地发布样例 · 分类深链接 / 图解 / 测量工具
- ✅ **首页渲染 4 张分类卡片** — cards=4
- ✅ **导航含首页 + 4 分类共 5 个深链接** — nav=5
- ✅ **首页构建基线徽章与目标挂载前缀一致** — badge="/flora/" expected=/flora/

![G1-home-first-visit 截图](shots/good-sub-G1-home-first-visit-home.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 1 | GET | `http://127.0.0.1:8789/flora/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 2 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 3 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 4 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 5 | GET | `http://127.0.0.1:8789/flora/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 6 | GET | `http://127.0.0.1:8789/flora/assets/img/conifer.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 7 | GET | `http://127.0.0.1:8789/flora/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 8 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 G2-category-deeplink-refresh：分类深链接直达并直接刷新

结论：✅ 通过

断言：
- ✅ **深链接 URL 保持为分类目录地址** — page.url=http://127.0.0.1:8789/flora/categories/fern/
- ✅ **分类页标题为「蕨类植物门」** — 蕨类植物门
- ✅ **分类下有 3 个标本行** — rows=3
- ✅ **导航高亮当前分类 fern** — active=1

![G2-category-deeplink-refresh 截图](shots/good-sub-G2-category-deeplink-refresh-category-fern.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 9 | GET | `http://127.0.0.1:8789/flora/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 10 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 11 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 12 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 13 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 14 | GET | `http://127.0.0.1:8789/flora/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 15 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 16 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 17 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 18 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 G3-diagram-on-demand：点击「查看图解」：按需脚本/样式/数据加载与标注交互

结论：✅ 通过

断言：
- ✅ **图解 SVG 渲染出 3 组标注** — groups=3 labels=3
- ✅ **diagram.js 按需脚本 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/js/diagram.js → 200
- ✅ **diagram-art.css 共享绘图样式 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/css/diagram-art.css → 200
- ✅ **diagram.css 按需样式 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/css/diagram.css → 200
- ✅ **diagrams.json 辅助数据 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/data/diagrams.json → 200
- ✅ **flora.json 目录数据 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/data/flora.json → 200
- ✅ **本场景所有请求均通过（无 404/前缀错误）**
- ✅ **点击「隐藏标注」后 SVG 进入 labels-off 状态** — labelsOff=true text=显示标注
- ✅ **点击标注列表项高亮对应图上标注组** — highlighted=1

![G3-diagram-on-demand 截图](shots/good-sub-G3-diagram-on-demand-diagram-open.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 19 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 20 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 21 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 22 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 23 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 24 | GET | `http://127.0.0.1:8789/flora/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |

### 场景 G4-diagram-standalone-refresh：例图独立页深链接直达/刷新与浏览器返回

结论：✅ 通过

断言：
- ✅ **刷新独立深链接后图解仍然渲染（无错误面板）** — errors=0 annos=3
- ✅ **独立页入口 diagram-page.js 在深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/js/diagram-page.js → 200
- ✅ **base.js 相对导入 在深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/js/base.js → 200
- ✅ **动态加载 diagram.js 在深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/js/diagram.js → 200
- ✅ **diagram.css 在深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/css/diagram.css → 200
- ✅ **diagrams.json 在深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/data/diagrams.json → 200
- ✅ **独立页「返回分类」链接回到蕨类分类页**
- ✅ **浏览器后退后例图独立页仍可用**

![G4-diagram-standalone-refresh 截图](shots/good-sub-G4-diagram-standalone-refresh-diagram-standalone.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 25 | GET | `http://127.0.0.1:8789/flora/categories/fern/diagram.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 26 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 27 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 28 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-page.js` | 图解功能 | 例图独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 29 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 30 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 31 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 32 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 33 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 34 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 35 | GET | `http://127.0.0.1:8789/flora/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |
| 36 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 37 | GET | `http://127.0.0.1:8789/flora/categories/fern/diagram.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 38 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 39 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 40 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-page.js` | 图解功能 | 例图独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 41 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 42 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 43 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 44 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 45 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 46 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 47 | GET | `http://127.0.0.1:8789/flora/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |
| 48 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 49 | GET | `http://127.0.0.1:8789/flora/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 50 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 51 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 52 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 53 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 54 | GET | `http://127.0.0.1:8789/flora/categories/fern/diagram.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 55 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 56 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 57 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-page.js` | 图解功能 | 例图独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 58 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 59 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 60 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 61 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 62 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 63 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 64 | GET | `http://127.0.0.1:8789/flora/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |

### 场景 G5-measure-on-demand：测量工具按需加载、真实点击两点测距与比例尺切换

结论：✅ 通过

断言：
- ✅ **比例尺预设来自 measure-presets.json（3 个选项）** — options=3
- ✅ **measure.js 按需脚本 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/js/measure.js → 200
- ✅ **diagram-render.js 共享 chunk 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/js/diagram-render.js → 200
- ✅ **diagram-art.css 共享绘图样式 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/css/diagram-art.css → 200
- ✅ **tool.css 按需样式 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/css/tool.css → 200
- ✅ **measure-presets.json 辅助数据 请求成功且前缀正确** — http://127.0.0.1:8789/flora/assets/data/measure-presets.json → 200
- ✅ **测量场景所有请求均通过**
- ✅ **测量底图 SVG 有可见尺寸** — {"x":234,"y":260.65625,"width":552.703125,"height":386.890625}
- ✅ **两点测距结果约为 2.00 cm（默认 100 单位/cm，图上距离≈200 单位）** — cm=2
- ✅ **SVG 上绘制了测量线与长度标签** — lines=1 tag=2.00 cm
- ✅ **切换「叶片特写比例」后读数重算为约 3.33 cm** — cm=3.33
- ✅ **清除测量后结果复位、测量线移除** — result=— lines=0

![G5-measure-on-demand 截图](shots/good-sub-G5-measure-on-demand-measure-result.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 65 | GET | `http://127.0.0.1:8789/flora/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 66 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | — | ✔ | ⚠️ 重复请求被浏览器中止（同名资源另有 2xx 记录，资源可达） |
| 67 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 68 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 69 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 70 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 71 | GET | `http://127.0.0.1:8789/flora/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 72 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 73 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 74 | GET | `http://127.0.0.1:8789/flora/assets/css/tool.css` | 测量工具 | 按需样式 tool.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 75 | GET | `http://127.0.0.1:8789/flora/assets/data/measure-presets.json` | 测量工具 | 辅助数据 measure-presets.json（比例尺） | fetch | 200 | ✔ | ✅ 通过 |
| 76 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |

### 场景 G6-measure-standalone-refresh：测量工具独立页深链接直达/刷新

结论：✅ 通过

断言：
- ✅ **刷新测量独立深链接后工具就绪且无错误** — errors=0 options=3
- ✅ **measure-page.js 在测量深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/js/measure-page.js → 200
- ✅ **measure.js 在测量深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/js/measure.js → 200
- ✅ **tool.css 在测量深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/css/tool.css → 200
- ✅ **measure-presets.json 在测量深链接刷新时正确找到** — http://127.0.0.1:8789/flora/assets/data/measure-presets.json → 200

![G6-measure-standalone-refresh 截图](shots/good-sub-G6-measure-standalone-refresh-measure-standalone.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 77 | GET | `http://127.0.0.1:8789/flora/categories/fern/measure.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 78 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 79 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 80 | GET | `http://127.0.0.1:8789/flora/assets/js/measure-page.js` | 测量工具 | 测量独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 81 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 82 | GET | `http://127.0.0.1:8789/flora/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 83 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 84 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 85 | GET | `http://127.0.0.1:8789/flora/assets/css/tool.css` | 测量工具 | 按需样式 tool.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 86 | GET | `http://127.0.0.1:8789/flora/assets/data/measure-presets.json` | 测量工具 | 辅助数据 measure-presets.json（比例尺） | fetch | 200 | ✔ | ✅ 通过 |
| 87 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 88 | GET | `http://127.0.0.1:8789/flora/categories/fern/measure.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 89 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 90 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 91 | GET | `http://127.0.0.1:8789/flora/assets/js/measure-page.js` | 测量工具 | 测量独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 92 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 93 | GET | `http://127.0.0.1:8789/flora/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 94 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 95 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 96 | GET | `http://127.0.0.1:8789/flora/assets/css/tool.css` | 测量工具 | 按需样式 tool.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 97 | GET | `http://127.0.0.1:8789/flora/assets/data/measure-presets.json` | 测量工具 | 辅助数据 measure-presets.json（比例尺） | fetch | 200 | ✔ | ✅ 通过 |
| 98 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 99 | GET | `http://127.0.0.1:8789/flora/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 100 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 101 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 102 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 103 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 G7-cross-category-navigation：跨分类导航、兰科/苔藓深链接与浏览器返回

结论：✅ 通过

断言：
- ✅ **导航到苔藓分类深链接** — 苔藓植物门 rows=3
- ✅ **苔藓标本图解按 spec=moss-01 取到对应数据（葫芦藓）** — 葫芦藓 · 孢蒴与蒴柄
- ✅ **点击品牌回到首页** — http://127.0.0.1:8789/flora/
- ✅ **首页卡片进入兰科分类深链接**
- ✅ **浏览器后退回到首页且卡片可用**

![G7-cross-category-navigation 截图](shots/good-sub-G7-cross-category-navigation-moss-diagram.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 104 | GET | `http://127.0.0.1:8789/flora/categories/moss/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 105 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 106 | GET | `http://127.0.0.1:8789/flora/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 107 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 108 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 109 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 110 | GET | `http://127.0.0.1:8789/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 111 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 112 | GET | `http://127.0.0.1:8789/flora/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 113 | GET | `http://127.0.0.1:8789/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 114 | GET | `http://127.0.0.1:8789/flora/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |
| 115 | GET | `http://127.0.0.1:8789/flora/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 116 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 117 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 118 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 119 | GET | `http://127.0.0.1:8789/flora/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 120 | GET | `http://127.0.0.1:8789/flora/assets/img/conifer.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 121 | GET | `http://127.0.0.1:8789/flora/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 122 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 123 | GET | `http://127.0.0.1:8789/flora/categories/orchid/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 124 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 125 | GET | `http://127.0.0.1:8789/flora/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 126 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 127 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 128 | GET | `http://127.0.0.1:8789/flora/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 129 | GET | `http://127.0.0.1:8789/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 130 | GET | `http://127.0.0.1:8789/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 131 | GET | `http://127.0.0.1:8789/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 132 | GET | `http://127.0.0.1:8789/flora/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 133 | GET | `http://127.0.0.1:8789/flora/assets/img/conifer.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 134 | GET | `http://127.0.0.1:8789/flora/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 135 | GET | `http://127.0.0.1:8789/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

---

## 目标 broken-sub · 故意损坏的发布样例（档案子目录，懒加载路径错误）

- 挂载类型：故意损坏样例
- 服务源：`http://127.0.0.1:8790`
- 挂载前缀（构建 base）：`/archive/flora/`
- 入口地址：`http://127.0.0.1:8790/archive/flora/`
- 目标结论：**🔎 损坏已按预期定位**

### 场景结果总览

| 场景 | 结论 | 断言通过 | 捕获请求 | 截图 |
|---|---|---:|---:|---|
| B1-broken-home-ok · 损坏样例首页首访（首屏资源应全部位于正确前缀） | ✅ 通过 | 3/3 | 8 | [截图](shots/broken-sub-B1-broken-home-ok-broken-home.png) |
| B2-broken-category-deeplink-ok · 损坏样例分类深链接直达/刷新（导航本身正常） | ✅ 通过 | 2/2 | 10 | [截图](shots/broken-sub-B2-broken-category-deeplink-ok-broken-category.png) |
| B3-broken-diagram-wrong-path · 损坏样例点击图解：定位错误访问路径与 404 包请求 | 🔎 已定位（预期损坏被检出） | 5/5 | 2 | [截图](shots/broken-sub-B3-broken-diagram-wrong-path-error.png) |
| B4-broken-measure-wrong-path · 损坏样例点击测量工具：定位第二条错误访问路径 | 🔎 已定位（预期损坏被检出） | 3/3 | 2 | [截图](shots/broken-sub-B4-broken-measure-wrong-path-error.png) |
| B5-broken-standalone-contrast · 对照：损坏样例的例图独立深链接（未被注入的入口路径）仍可用 | ✅ 通过 | 1/1 | 12 | [截图](shots/broken-sub-B5-broken-standalone-contrast-standalone-contrast.png) |

### 场景 B1-broken-home-ok：损坏样例首页首访（首屏资源应全部位于正确前缀）

结论：✅ 通过

断言：
- ✅ **损坏样例首页仍正常渲染 4 卡片（复现“首页看起来正常”）**
- ✅ **首页基线徽章为 /archive/flora/** — badge=/archive/flora/
- ✅ **首页场景无错误前缀请求**

![B1-broken-home-ok 截图](shots/broken-sub-B1-broken-home-ok-broken-home.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 1 | GET | `http://127.0.0.1:8790/archive/flora/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 2 | GET | `http://127.0.0.1:8790/archive/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 3 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 4 | GET | `http://127.0.0.1:8790/archive/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 5 | GET | `http://127.0.0.1:8790/archive/flora/assets/img/moss.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 6 | GET | `http://127.0.0.1:8790/archive/flora/assets/img/conifer.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 7 | GET | `http://127.0.0.1:8790/archive/flora/assets/img/orchid.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 8 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 B2-broken-category-deeplink-ok：损坏样例分类深链接直达/刷新（导航本身正常）

结论：✅ 通过

断言：
- ✅ **分类深链接刷新后 3 个标本行正常**
- ✅ **分类页首屏请求全部带正确前缀**

![B2-broken-category-deeplink-ok 截图](shots/broken-sub-B2-broken-category-deeplink-ok-broken-category.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 9 | GET | `http://127.0.0.1:8790/archive/flora/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 10 | GET | `http://127.0.0.1:8790/archive/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 11 | GET | `http://127.0.0.1:8790/archive/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 12 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 13 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 14 | GET | `http://127.0.0.1:8790/archive/flora/categories/fern/` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 15 | GET | `http://127.0.0.1:8790/archive/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 16 | GET | `http://127.0.0.1:8790/archive/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |
| 17 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 18 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |

### 场景 B3-broken-diagram-wrong-path：损坏样例点击图解：定位错误访问路径与 404 包请求

结论：🔎 已定位（预期损坏被检出）

断言：
- ✅ **错误面板展示了实际尝试的根绝对路径 /assets/js/diagram.js** — errPath=/assets/js/diagram.js
- ✅ **捕获到对错误完整地址的请求** — http://127.0.0.1:8790/assets/js/diagram.js
- ✅ **错误请求返回 404** — status=404
- ✅ **错误请求 URL 缺少挂载前缀（prefixOk=false）** — http://127.0.0.1:8790/assets/js/diagram.js prefixOk=false
- ✅ **正确前缀地址对照探活返回 200（证明文件存在、只是路径拼错）** — probe=200 http://127.0.0.1:8790/archive/flora/assets/js/diagram.js

![B3-broken-diagram-wrong-path 截图](shots/broken-sub-B3-broken-diagram-wrong-path-error.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 19 | GET | `http://127.0.0.1:8790/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 404 | ✘ 不符 | ❌ 404 |
| 20 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import）｜检查器对照探活 | fetch | 200 | ✔ | ✅ 通过 |

### 场景 B4-broken-measure-wrong-path：损坏样例点击测量工具：定位第二条错误访问路径

结论：🔎 已定位（预期损坏被检出）

断言：
- ✅ **测量按钮错误路径为 /assets/js/measure.js** — errPath=/assets/js/measure.js
- ✅ **错误测量脚本请求 404 且前缀不符** — status=404
- ✅ **正确测量脚本地址对照探活 200** — probe=200

![B4-broken-measure-wrong-path 截图](shots/broken-sub-B4-broken-measure-wrong-path-error.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 21 | GET | `http://127.0.0.1:8790/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import） | script | 404 | ✘ 不符 | ❌ 404 |
| 22 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/measure.js` | 测量工具 | 按需脚本 measure.js（动态 import）｜检查器对照探活 | fetch | 200 | ✔ | ✅ 通过 |

### 场景 B5-broken-standalone-contrast：对照：损坏样例的例图独立深链接（未被注入的入口路径）仍可用

结论：✅ 通过

断言：
- ✅ **独立页走 diagram-page.js + asset() 正确前缀，图解正常渲染** — errors=0

![B5-broken-standalone-contrast 截图](shots/broken-sub-B5-broken-standalone-contrast-standalone-contrast.png)

请求明细（完整地址 / 功能归属 / 是否通过）：

| # | 方法 | 完整请求地址 | 归属功能 | 资源角色 | 类型 | 状态 | 挂载前缀 | 结果 |
|---:|---|---|---|---|---|---|---|---|
| 23 | GET | `http://127.0.0.1:8790/archive/flora/categories/fern/diagram.html?spec=fern-01` | 页面导航 | HTML 文档 / 深链接 | document | 200 | ✔ | ✅ 通过 |
| 24 | GET | `http://127.0.0.1:8790/archive/flora/assets/css/base.css` | 站点框架 | 基础样式 base.css（首屏） | stylesheet | 200 | ✔ | ✅ 通过 |
| 25 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/app.js` | 站点框架 | 导航与按需加载器 app.js（首屏） | script | 200 | ✔ | ✅ 通过 |
| 26 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/diagram-page.js` | 图解功能 | 例图独立页入口脚本 | script | 200 | ✔ | ✅ 通过 |
| 27 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/base.js` | 站点框架 | 基路径运行时 base.js | script | 200 | ✔ | ✅ 通过 |
| 28 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/diagram.js` | 图解功能 | 按需脚本 diagram.js（动态 import） | script | 200 | ✔ | ✅ 通过 |
| 29 | GET | `http://127.0.0.1:8790/archive/flora/assets/js/diagram-render.js` | 图解/测量共享 | 形态绘图 chunk diagram-render.js | script | 200 | ✔ | ✅ 通过 |
| 30 | GET | `http://127.0.0.1:8790/archive/flora/assets/css/diagram-art.css` | 图解/测量共享 | 共享形态绘图样式 diagram-art.css（两个按需功能都加载） | stylesheet | 200 | ✔ | ✅ 通过 |
| 31 | GET | `http://127.0.0.1:8790/archive/flora/assets/css/diagram.css` | 图解功能 | 按需样式 diagram.css | stylesheet | 200 | ✔ | ✅ 通过 |
| 32 | GET | `http://127.0.0.1:8790/archive/flora/assets/data/diagrams.json` | 图解功能 | 辅助数据 diagrams.json（标注坐标） | fetch | 200 | ✔ | ✅ 通过 |
| 33 | GET | `http://127.0.0.1:8790/archive/flora/assets/data/flora.json` | 植物志数据 | 目录数据 flora.json | fetch | 200 | ✔ | ✅ 通过 |
| 34 | GET | `http://127.0.0.1:8790/archive/flora/assets/img/fern.svg` | 植物例图 | 分类/标本 SVG 插图 | image | 200 | ✔ | ✅ 通过 |

### 浏览器控制台错误

- [B3-broken-diagram-wrong-path] Failed to load resource: the server responded with a status of 404 (Not Found)
- [B3-broken-diagram-wrong-path] [flora:lazy] feature=diagram FAILED url=/assets/js/diagram.js TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:8790/assets/js/diagram.js
- [B4-broken-measure-wrong-path] Failed to load resource: the server responded with a status of 404 (Not Found)
- [B4-broken-measure-wrong-path] [flora:lazy] feature=measure FAILED url=/assets/js/measure.js TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:8790/assets/js/measure.js

---

## 5. 复现方式

```bash
npm install        # 安装 Playwright（浏览器使用本机已缓存的 Chromium）
npm run verify     # 构建 root/sub 两种产物 + 生成损坏样例 + 启动三个挂载服务 + 跑浏览器检查 + 生成报告
# 或分步：
npm run build
npm run make:broken
npm run serve:all  # 另开终端，可手动浏览三个样例地址
npm run check      # 对已运行的 8788/8789/8790 三个服务执行检查
```
