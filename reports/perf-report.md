# 校准记录谱系检视台 —— 真实浏览器性能实测报告

- 生成时间：2026-12-11T00:58:06.074Z
- 浏览器：159.0.8154.59（/Applications/Google Chrome.app/Contents/MacOS/Google Chrome）
- 视口：1440×900 · 本地静态托管 dist 生产构建 · CDP 禁缓存
- 固定数据：12,000 条记录节点 / 34,231 条类型化关系边
- 身份陷阱锚点：同名 A=CAL-000013 / B=CAL-000018（「标准铂电阻温度计 SPRT-25 校准记录」）；近似标识 CAL-000123 / CAL-001230；CAL-000427 / CAL-004270

## 1. 结论

**断言 21/21 通过**，全部满足任务要求。

### 冷开摘要（只加载摘要）
- **首次可操作时刻（summary-interactive 标记，相对 navigationStart）：84 ms**
- 首次绘制 FP：40 ms；首次内容绘制 FCP：40 ms；导航到 ready 墙钟：594 ms
- 冷开资源 6 个，摘要侧 CDP 字节合计约 **5306.2 KiB**（含 records.json 5255.5 KiB）
- 冷开图形相关请求数：**0**（要求为 0）；冷开 Worker 数：**0**
- 稳定标识搜索 `CAL-000013` 唯一命中：1 条
- 冷开空闲 3000ms 后台任务耗时 Δ：6.69 ms；长任务 0 个 / 0 ms

### 图形资源字节（首次展开）

| 资源 | 类别 | CDP 字节 | ResourceTiming encodedBody | 磁盘文件 |
| --- | --- | ---: | ---: | ---: |
| `/assets/graph-qqzp7YQZ.js` | graph-chunk | 24109 | 23894 | 23.3 KiB |
| `/assets/graph-DZPzApnJ.css` | graph-css | 7436 | 7228 | 7.1 KiB |
| `/data/relations.json` | relations-data | 4256955 | 4256737 | 4157.0 KiB |
| `/assets/graph-worker-Bni1dFNo.js` | worker | — | 3751 | 3.7 KiB |
| **合计（CDP 口径）** | | **4288500** | | **4191.0 KiB** |

> 图形代码（graph chunk + graph CSS）与布局 Worker 均为动态/按需资源；4.16 MiB 的 relations.json 仅在首次展开时请求。冷开 HTML 只引用 index 与 app-core 及摘要 CSS。

### 多轮开关后的后台开销回落

| 轮次 | 打开墙钟 ms | 视图节点/边 | 计算/布局 ms | 关闭后空闲任务 Δms | 空闲长任务数 | 存活 Worker | 堆占用 MB |
| ---: | ---: | --- | --- | ---: | ---: | ---: | ---: |
| 1 | 428 | 7/10 | 2.6/2.6 | 0.82 | 0 | 0 | 16.9 |
| 2 | 434 | 61/107 | 5.8/5.4 | 1.11 | 0 | 0 | 16.9 |
| 3 | 439 | 61/107 | 5.9/5.6 | 0.98 | 0 | 0 | 25.8 |
| 4 | 437 | 61/107 | 5.5/5.2 | 0.92 | 0 | 0 | 20.3 |
| 5 | 429 | 7/10 | 3.3/3.1 | 1.17 | 0 | 0 | 27.0 |

- 冷开基线空闲任务 Δ：6.69 ms；第 5 轮关闭后：1.17 ms；比值 **0.17×**；长任务 0 → 0
- 生命周期计数：Worker 创建 5 / 终止 5；RAF 调度/执行累计 23/19（静止后不再增长）；过期筛选中止 0、过期图形回复丢弃 4

## 2. 身份一致性往返

- **sameNameA** `CAL-000013`：摘要选中=CAL-000013，图形焦点=CAL-000013，返回摘要详情=CAL-000013，再进入焦点=CAL-000013，二次返回=CAL-000013
- **sameNameB** `CAL-000018`：摘要选中=CAL-000018，图形焦点=CAL-000018，返回摘要详情=CAL-000018，再进入焦点=CAL-000018，二次返回=CAL-000018

## 3. 竞态防护

- 筛选引擎 8 路重叠：旧运行作废 7 路，成功提交 1 路（最后条件 三坐标）
- UI 快速替换 8 次：最终命中 1000，独立计数期望 1000，挂载行 21
- 图形快速焦点：最后请求 CAL-004991，最终焦点 CAL-004991，丢弃过期回复 4 条

## 4. 断言清单

- ✅ **cold-no-graph-request** 冷开摘要不请求任何关系图资源（graph chunk/worker/relations） — `graph 请求数=0`
- ✅ **cold-no-worker** 冷开摘要不创建 Worker — `workers=0`
- ✅ **cold-tti** 摘要首次可操作时刻 < 2000ms（固定 12000 节点） — `TTI=84ms FCP=40ms`
- ✅ **cold-dataset** 冷开数据节点数 ≥ 10000 — `count=12000`
- ✅ **cold-id-search** 稳定标识可直达搜索且唯一命中 — `count=1`
- ✅ **summary-input-while-graph** 图形展开后摘要筛选输入仍可持续使用且不影响图形焦点 — `matched=1000 expected=1000 focus=CAL-000013`
- ✅ **graph-stale-focus** 快速切换焦点时迟到回复不覆盖当前视图 — `last=CAL-004991 final=CAL-004991 stale=4`
- ✅ **rounds-worker-reclaimed** 5 轮开关后 Worker 全部终止、无残留 — `created=5 terminated=5 live=0`
- ✅ **overhead-fallback** 多轮开关后空闲后台开销回落到冷开水平（≤冷开3倍且≤100ms，无长任务） — `cold=6.69ms final=1.17ms ratio=0.17 longTasks=0`
- ✅ **graph-bytes-recorded** 首次展开记录到图形资源字节且关系数据为最大项 — `resources=4 diskTotal=4191.0KiB`
- ✅ **identity-sameNameA** 同名/近似标识 CAL-000013：摘要→图形→返回→再进入 选中始终一致 — `summary=CAL-000013 graph=CAL-000013 return=CAL-000013 reenter=CAL-000013`
- ✅ **identity-sameNameB** 同名/近似标识 CAL-000018：摘要→图形→返回→再进入 选中始终一致 — `summary=CAL-000018 graph=CAL-000018 return=CAL-000018 reenter=CAL-000018`
- ✅ **same-name-distinct** 两个完全同名记录 A/B 分别直达且互不串选 — `CAL-000013 vs CAL-000018（同名：标准铂电阻温度计 SPRT-25 校准记录）`
- ✅ **near-id-distinct** 近似标识 CAL-000123 / CAL-001230 直达为不同记录 — `CAL-000123 -> CAL-001230`
- ✅ **state-persistence** 刷新后恢复筛选与选中（有效状态），选中仍是同名 B — `query="标准铂电阻温度计 SPRT-25 校准记录" selected=CAL-000018`
- ✅ **invalid-hash-summary** 非法摘要标识被忽略并提示，不产生伪选中 — `selected=null toast="链接中的稳定标识不存在：NOPE-999，已忽略该直达参数"`
- ✅ **invalid-hash-graph** 非法图形标识回退摘要且不挂载图形 — `graphOpen=false mounted=false toast="图形链接缺少有效的稳定标识，已返回摘要"`
- ✅ **race-filter-engine** 筛选管线 8 路重叠：7 路旧运行作废、仅最后一路提交 — `stale=7 fulfilled=1 gen=9`
- ✅ **race-ui-filter** UI 快速替换 8 次筛选后视图与最后条件一致 — `matched=1000 expected=1000 rows=21`
- ✅ **race-graph-focus** 图形快速切换焦点后最终视图 = 最后请求（旧回复被代次丢弃） — `{"requestedLast":"CAL-004991","finalFocus":"CAL-004991","staleGraphReplies":4,"visibleNodes":7}`
- ✅ **no-page-errors** 整个实测过程无未捕获页面错误 — `no errors`
