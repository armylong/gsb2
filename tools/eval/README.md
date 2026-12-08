# 评测脚本 tools/eval

`run-check.mjs` 是任务 49435 第 5 条要求的真实 Chrome 两标签页验收脚本，也是本次交付的回归入口。

## 运行

```bash
# 仓库根目录
npm install            # 安装 puppeteer-core（复用系统 Chrome，不下载浏览器）
npm run eval           # 等价于 node tools/eval/run-check.mjs
```

默认使用系统 Chrome：

- macOS：`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
- 可用 `CHROME_PATH=/path/to/chrome npm run eval` 覆盖；
- 可用 `HEADLESS=1` 跑新无头模式（前后台 visibility 行为以有头模式为准，正式报告来自默认有头运行）；
- 可用 `CYCLES=8 HIDE_MS=8000` 调整周期数与后台停留。

脚本会自己 `import ../serve.mjs` 在随机端口起静态服务，不需要先 `npm start`；结束时自动关闭浏览器与服务。退出码 `0` 表示全部断言通过，`2` 表示有断言失败（报告仍会落盘）。

## 它做了什么

1. 静态约束：`index.html` 不引用 `replay/` 引擎；`replay.html` 含静态返回链接与动态 import；数据样本等间隔且覆盖 0–1500s；记录数据/SVG 的 SHA-256。
2. 标签页 O 打开概况页：采集 `PerformanceResourceTiming` 首屏瀑布与 DOM 渲染结果，断言不请求任何 `replay/` 资源。
3. 真实点击概况页「进入升降回放」，回放 DOM 一出现就检查返回链接可用并立即点击返回，计时并验证回到概况（加载竞速）。
4. 标签页 R 打开回放页：验证懒加载链 `replay.js → session/clock → canvas-renderer.js（动态 import）→ profile-backdrop.svg（Image）` 的存在与先后顺序，以及全部请求 200。
5. 功能：暂停态 750s 精确跳转、99999 钳制、非法输入拒绝、阶段 chip 跳 1060s、4× 倍速实测比值、单会话实例。
6. 前后台周期：1 个手动语义周期（默认不自动续播）+ N 个自动恢复周期；用 `bringToFront` 在两个真实标签页间切换，注入探针统计 rAF 回调/帧间隔/LongTask/visibility 事件，并读取应用快照与 CDP 性能指标；逐周期断言冻结、隐藏时长、切回首帧、前 2s 最大帧隔、帧产出、自动续播与单循环账。
7. 产物：`reports/metrics-<runId>.json`（全量）、`reports/metrics-latest.json`（最新副本）、`reports/shots/*.png`（关键节点截图）。

报告解读见仓库根目录 `docs/前后台切换实测报告.md`。

注意：puppeteer-core 26 已移除 `page.fill` / `page.waitForTimeout`，脚本中输入用原生赋值 + 真实事件、等待用自定义 `sleep`；按钮与链接操作仍走真实 `page.click`。
