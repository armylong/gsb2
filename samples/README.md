# 可重放的慢速 / 失败样例

这里是需求第 5 条的交付物：三组**在真实页面上重放**的网络样例，
每组都产出「请求对应的场次/语言 ↔ 当前可见行 ↔ 保存的复核位置」对照证据。

## 一键重放

```bash
cd 仓库根目录
npm install        # 首次需要：esbuild + playwright-core（复用本机 Google Chrome）
npm run build      # 若 dist/ 已存在，replay 也会直接使用；脚本发现缺失会自动构建

npm run replay                 # 三组全部重放
npm run replay:slow            # 仅 slow-arrival
npm run replay:failure         # 仅 failure-retry
npm run replay:missing         # 仅 missing-language
```

每个样例都会：

1. 用 `server/serve.mjs --scenario <id>` 起一个独立的本地生产服务器（空闲端口）；
2. 用 Playwright 驱动**系统 Google Chrome**（1440×900，全新上下文，录制 HAR）；
3. 按 `scripts/cases/<id>.mjs` 的真实用户剧本操作页面（点击场次、切语言、滚动定位、
   标记复核、开第二个页面检查前场屏、重开页面）；
4. 收集浏览器网络记录、页面 `window.__REH__.getSnapshot()` 检查点、rAF 像素采样；
5. 写出三份产物：

| 文件 | 内容 |
| --- | --- |
| `traces/<id>.json` | 完整结构化 trace：断言、检查点快照、对照行、测量值、全部网络记录、控制台错误 |
| `traces/<id>.md` | 人读报告：**请求↔场次/语言↔当前可见行↔复核位置对照表**、断言明细、测量、请求瀑布 |
| `traces/<id>.har` | 真实 HAR，可拖入 Chrome DevTools → Network 重看每个请求/响应 |

当前已录制的结果（本机 Chrome 实测，时间戳见 JSON）：

- `slow-arrival`：**22/22**。s03/en 延迟 6s；迟到提交使锚行自然位移 257.23px，
  锚定补偿残差 0.23px；369 帧逐帧最大偏离 0.24px（≤3px）；长行折 4 个行盒；
  重开恢复 `s03/zh/s03-l09`，行顶 190.25px。
- `failure-retry`：**14/14**。s04/en 首次 500、重试 200；失败期间中文与前场可用；
  重试到位 Δ=0.16px；重开恢复 `s04/zh/s04-l03`。
- `missing-language`：**12/12**。s05/en 持续 404；中文可标记 `s05-l02`；
  重试仍 404 但页面不崩溃；重开恢复 `s05/zh/s05-l02`。

> 像素数值会因机器/字体渲染有亚像素级波动，断言阈值固定为 3px，余量很大。
> 重新运行会覆盖 `traces/` 下同名产物。

## 场景规则从哪来

规则定义在 [`scenarios.json`](./scenarios.json)，由服务器在数据通道上注入：

- `delayMs`：返回前等待，模拟慢速译稿；
- `fail: 500 | 404` + `failTimes`：前 N 次命中返回错误（500 模拟服务端失败可重试；
  404 模拟稿子不存在/未到，`missing-language` 同时数据文件本身也不存在）；
- `match` 按 `scene` / `lang` / `pathIncludes` 匹配，可精确到某一场某一种语言。

另有 `race-stale` 规则（s02/zh 延迟 2.6s）供 `scripts/verify.mjs` 第 4 节用
Playwright 路由做「切场后旧响应落地」对抗测试；那条链路的断言在
`logs/verify-report.txt` 与 `reports/verify-result.json`。

## 不跑自动化，手动复现对照

```bash
npm run build
npm run serve -- --scenario slow-arrival
# 打开 http://127.0.0.1:4173/rehearsal/
# 另开 http://127.0.0.1:4173/foh/ 观察前场屏不受影响
```

联排页右侧「对照探针」实时显示：

- **保存的复核位置**：localStorage 原始 JSON（`festival-rehearsal:review:v1`）；
- **当前可见行**：参考线（滚动视口顶下 150px）最近的 `data-line-id` 与行顶偏移；
- **锚定与布局指标**：最近一次渲染补偿残差（≤3px 标绿）、加载后 CLS、像素采样；
- **请求流水**：每条 `/data/scenes/<场次>.<语言>.json` 的状态、耗时、
  以及响应是否上屏（竞态过期时为橙色「迟到·未上屏」）。

DevTools 控制台还可以直接读：

```js
__REH__.getSnapshot()      // 页面内全部对照状态
__FOH__.getState()          // 前场页状态；requestedSceneChunks 必须为空
```

服务器侧另有 `logs/server-access.jsonl`（每条请求的路径、场次、语言、状态、
**实际传输字节**、gzip 编码、注入延迟）与 `GET /__requests` 内存记录，
可与浏览器侧记录逐条对账。
