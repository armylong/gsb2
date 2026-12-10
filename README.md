# 温室遮阳 · 开合记录回看样例

一个本地的轻量页面：显示温室遮阳状态，自动播放一天的假开合记录，规则解释默认不加载、点开才请求；可以制造两种可复现的卡顿（慢下载 / 慢执行），卡顿期间积压的日志在恢复后一次性补发，回看仍按**发生时间**归位。

## 快速开始

```bash
npm install          # 仅 esbuild + puppeteer-core，不下载 Chromium
npm run build        # 产出 dist/（生产构建）
npm start            # http://127.0.0.1:8770/（把 dist 跑起来）
npm test             # 纯数据层排序/对齐单元测试（不依赖浏览器）
npm run verify       # 用本机真实 Chrome 跑全部核对项，产 verify-report.json
```

`npm run verify` 使用系统 Chrome（默认 `/Applications/Google Chrome.app`，可用 `CHROME_BIN` 覆盖），不会下载 Chromium。

## 页面怎么用

1. **播放 / 暂停**：顶部按钮控制回放；一轮 = 压缩到约 28 秒的一天记录，播放头时间与过滤用的小时分钟一致。
2. **打开规则**：规则解释默认空着，点击「打开规则」才请求 `assets/rules/rules-irrigation.rules`；切到别的例子再请求另一份，切回已打开的立即命中缓存。
3. **触发慢下载**：会先要求你已经下载过一次规则，然后从 `/stall/rules-download.txt` 以约 40ms/1KB 的速度流式下载约 48KB。期间回放继续走、日志在浏览器端积压，资源耗时约 2 秒、**没有长任务**。
4. **触发慢执行**：不发任何请求，对已下载的规则做一次约 2.5 秒的同步解析，**产生一次长任务**，期间积压的日志在同步块返回后一次性补发。
5. **按发生时段过滤**：选起止时间应用即可；切换「按发生顺序 / 按到达顺序」两种视图对比。
6. **当前运行 / 上一轮**：每次「重放本轮」或「下一轮」都会启用新的 `runId`（`roundN-sM`），旧运行落到「上一轮」卡片；两条运行的事件集合互不重叠。

## 记录为什么能对到"操作那一秒"

每条记录有两个时钟：

- `occurredAt`：脚本/操作真正发生的时刻（回放时钟里的发生时间）
- `receivedAt`：日志到达浏览器的时刻（正常 = 发生时间 + 小延迟；卡顿补发 = 补发瞬间 + 批次内序号）

`src/logs/store.js` 永远按 `occurredAt`（再按 `receivedAt`、`id`）重建行，不在摄入时追加。因此：

- 整批补发的日志会落到它们各自所属操作行里，`开合指令 → 实际显示 → 脚本任务` 顺序不变；
- 迟到的"开合指令"仍然会开出那一行，晚到的显示/任务挂在行内；
- `Run.alignment()` 用 `missingDisplay` / `orphans` / `invertedArrival` 三个计数把这条不变量量化，页面上「对齐缺口」就是它；
- 「按到达顺序」视图按摄入批次分组，补发批会显示为同一时刻到达、但发生时间横跨很久的一组，这就是"不好对到那一秒"的可视证据。

## 两种卡顿的区别（都在 `src/app/stalls.js` + `scripts/server.js`）

| | 慢下载 | 慢执行 |
|---|---|---|
| 触网 | 是，`/stall/rules-*.txt` 慢速流式 | 否 |
| Resource Timing | 约 2s 的 fetch | 无新增 |
| 长任务 | 0 | 1 次，约 2.5s |
| 积压日志 | fetch 期间及之后 | 同步块期间 |
| 与规则的关系 | 必须在首次规则下载完成之后才允许触发 | 同样要求规则已下载 |

`npm run verify` 的 `[2]` 段核对的正是上表。

## 真实 Chrome 核对（`scripts/verify.js`）

`npm run verify` 会：

- `[1]` 点击前 0 条 rules 请求，点击后恰好 1 条；切换例子 +1 条，切回缓存 +0 条，首请求发生在点击之后；
- `[2]` 慢下载出现在规则下载之后、无长任务、资源耗时达标；慢执行 1 次长任务、0 新请求；两者都有补发；
- `[3]` 实际请求集合与 `dist/build-report.json` 一致（入口 + 样式，rules 不在入口里）；
- `[4]` 同一段 6000 行的采集循环，采集开关开/关时的采集自身耗时、帧采样次数可测；
- `[5]` 同一轮号重放得到完全相同的记录序列；换轮后当前/上一轮 runId 不同、事件互不泄漏；
- `[6]` 两处卡顿都发生后，操作行仍然完整、无孤立行、迟到行按发生顺序归位；补发批"同一瞬间到达、发生时间横跨 120 分钟"；时段过滤只保留发生时间在区间内的行。

报告写在仓库根目录 `verify-report.json`（已加入 `.gitignore`）。

## 目录

```
src/
  index.html styles.css
  app/main.js       页面接线与渲染
  app/playback.js   回放时钟、批补发、skipToEnd、localMidnight
  app/stalls.js     blockFor / fetchSlowRules / evaluateRules
  app/probe.js      采集层（帧采样、longtask/resource observer、逐行 mark）
  app/rules.js      规则 bundle 解析与按需加载
  app/rules-panel.js 解释面板（延迟打开、切例子、缓存）
  logs/catalog.js   确定性假记录（round 种子）
  logs/store.js     排序/对齐（Run / LogStore / rows / arrivalBatches / alignment）
assets/rules/       三份按需下载的规则文本
scripts/
  build.js          生产构建 + build-report.json
  server.js         本地服务 + /stall/rules-*.txt 慢速流
  verify.js         真实 Chrome 核对
tests/store.test.js 数据层单元测试
```

## 已知取舍

- 回放数据是假的，但时间关系是真实的：`occurredAt` 与 `receivedAt` 的差值在卡顿处被显式放大，其余处保持常规延迟。
- 慢执行用忙等实现，目的是让 Chrome 的 longtask observer 真实地记录到一次长任务；不是 `setTimeout` 放假延迟。
- `npm run verify` 依赖本机已安装 Chrome；无 Chrome 时 `[2]` 之后的核对会失败并给出原因。
