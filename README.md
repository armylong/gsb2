# 配电柜巡检卡 · 组件试验台（任务 49425）

一个围绕「配电柜巡检卡」的组件拆分试验台：首屏是一页巡检摘要，两项故障解释
（母排接头过热 / 绝缘电阻偏低）各有独立排版，其样式与逻辑在**首次打开对应项时
才按项加载**；并用真实 Chrome + CDP 留下资源瀑布、样式计算轨迹与截图证据，
对比拆分前后的首屏样式体积与可见时刻。

## 目录

```
web/                         拆分后（after）—— 主交付的试验台
  index.html                 摘要首屏（含试验控制台、轻量说明、解释抽屉外壳）
  favicon.svg
  assets/base.css            基础页唯一样式：摘要/控制台/抽屉外壳/加载骨架
  assets/app.js              核心：按需加载器 + 会话令牌 + 样式探针 + 竞速剧本 API
  explain/thermal/
    thermal.css              解释包 A：时序诊断排版（时间线/温度趋势图/分级阶梯）
    thermal.js               解释包 A 逻辑（图表交互、处置勾选），ESM 导出 mount()
  explain/insulation/
    insulation.css           解释包 B：表格式分级处置排版（检测表/判读矩阵/流程行）
    insulation.js            解释包 B 逻辑（表格选择、清单进度），ESM 导出 mount()

legacy/                      拆分前（before）对照站
  index.html                同一摘要内容；只引用合并后的 assets/all.css
  assets/all.css             由 build-legacy.mjs 拼接：base + 旧全局泄漏规则 + 两套解释 CSS
  assets/all.js              由 build-legacy.mjs 生成：两套模块去 ESM 后合并，首屏即挂载

tools/
  server.mjs                 零依赖静态服务器；任意资源支持 ?delay=ms 人为延迟
  build-legacy.mjs          从 web/ 同源源码生成 legacy 单体产物（保证对照公平）
  collect-evidence.mjs      真实 Chrome 取证：CDP 瀑布/CSS 事件/探针/截图/HAR/报告
  render-report.mjs          evidence/REPORT.md 渲染器
  smoke.mjs                  快速端到端冒烟脚本

evidence/                    取证产物（运行 collect-evidence.mjs 后生成）
  REPORT.md                  中文证据报告（指标、断言、证据映射、复现步骤）
  metrics.json / assertions.json
  waterfall.html / style-trace.html
  har/                       HAR 1.2 资源瀑布（可导入 Chrome DevTools）
  network-*.json             CDP 原始网络与 CSS 样式表挂载事件
  style-trace-*.json         页面事件流 + 100ms 计算样式采样
  shots/                     真实 Chrome 截图序列与两张证据图 PNG

package.json                 仅含 devDependency: puppeteer-core（复用系统 Chrome）
```

## 快速开始

```bash
npm install                 # 安装 puppeteer-core（不下载 Chromium，使用系统 Chrome）
node tools/build-legacy.mjs # 生成 legacy/assets/all.css 与 all.js
node tools/server.mjs        # http://127.0.0.1:8123/ （拆分版）  /legacy/ （对照版）
```

打开拆分版后，顶部「试验控制台」可设置两个解释包的资源延迟（毫秒），
或直接点「执行竞速剧本（A慢 → 切B → 退回摘要）」复现晚到资源竞速。
页面暴露 `window.__BENCH_API__` 与 `window.__BENCH_TRACE__` 供脚本/控制台检查。

## 一键取证

```bash
node tools/collect-evidence.mjs
# 可选：CHROME_PATH=/path/to/Chrome BENCH_RUNS=5 node tools/collect-evidence.mjs
```

脚本会自动拉起服务器、启动系统真实 Google Chrome（headless），完成：

1. 弱网（250ms RTT / 300KB·s⁻¹）下拆分前后各 3 次初始加载，采集 FCP、
   摘要样式可见时刻、首屏 CSS 字节与 CDP 瀑布，输出 HAR；
2. 慢网打开 thermal（延迟 2600ms）：截取加载期「背景摘要可读」与完整排版；
3. 竞速切换（thermal 2800ms / insulation 450ms）与极速回弹，
   逐采样比对摘要计算样式基线、校验过期令牌丢弃与 CSS 作用域审计；
4. 生成 `evidence/waterfall.html`、`evidence/style-trace.html` 并用真实 Chrome 截图，
   汇总 `evidence/REPORT.md`。

断言全部通过时进程退出码为 0，否则为 2。

## 为什么晚到资源串不了样式

- **物理拆分**：首屏只有 `base.css`（约 16KB）；两套解释 CSS（约 14.5KB / 12.5KB）
  与 JS 在首次打开对应项时才请求，拆分前单体 `all.css` 约 47KB 且含旧全局泄漏规则。
- **作用域隔离**：解释包每条 CSS 选择器都以 `[data-explain-panel="<kind>"]` 开头，
  与摘要的 `sum-*` 类名零交集；采集器用 Chrome CSSOM 逐条审计。
- **会话令牌**：每次打开/关闭递增 `seq`，迟到的资源 resolve 后若令牌过期只记录
  `mount:discarded-stale`，绝不挂载 DOM；关闭即清空抽屉容器卸载面板。
- **可观测证据**：`evidence/` 中的 HAR、CDP JSON、计算样式轨迹与截图即验证材料。
