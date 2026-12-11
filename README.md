# 窗框测量复核台（TypeScript 本机单页应用）

玻璃加工班窗框试装读数的本机复核页。无后端、无运行时框架依赖，`npm run build` 后任意静态服务器可开；
开发期 `npm run dev` 即用。合成工单覆盖 **50,000 条测量、mm/inch 两种单位、正好贴上下限的记录、
同一测点更正前后两版读数、重复型号不同编号的窗框**。

## 快速开始

```bash
npm install
npm run dev          # 开发，默认 http://localhost:5173
npm run build        # 类型检查 + 生产构建到 dist/
npm run preview      # 本机起生产版（4173）
npm test             # 19 个单元测试（判定口径/撤销/过期防护/报告）
npm run perf         # 10 个 Playwright 端到端 + 性能用例（本机 Chrome，4× CPU 降速）
npm run size         # 冷开传输体积核查（限值 150 KiB）
npm run reports      # 重新生成 public/reports 下的新旧两份 5 万条报告
```

> Playwright 直接调用本机 Google Chrome（`channel: 'chrome'`），不下载浏览器。
> 测试服务器固定 **4217** 端口且禁止复用，避免误用本机其他项目的 preview。

## 需求与实现对照

### 1. 测点、单位、含端点判定、显示与判定分离

- 内部所有读数与限值统一存为**整数微米**（`src/core/units.ts`）：mm 乘 1000、inch 乘 25400，四舍五入到微米。
- 判定是纯整数比较，**上下限含端点**：`lower <= reading - nominal <= upper` 才正常（`src/core/engine.ts`）。
- 界面同时给两列读数：「读数（录入）」是微米无损格式化；「页面舍入显示」故意少一位精度，
  仅用于展示，**永不回灌判定**。合成数据里内置「显示 0.10 看似合格、整数微米实际超差」的陷阱测点。
- 缺测（空读数）、超差、正常三类可在筛选框分别核对；读数与手写说明都按 pointId 归回原测点。

### 2. 判定期间不打断键盘操作与中文组词

- 整批判定在 **Web Worker** 中跑（`src/core/judge.worker.ts`），主线程只接收分块进度，
  50,000 条计算期间键盘切格、中文输入、撤销都不被阻塞。
- 网格是自研虚拟化表格（`src/ui/grid.ts`），只渲染可见行 + overscan，DOM 节点恒定在几十个。
- IME 保护：`compositionstart` 到 `compositionend` 之间
  - 不响应任何方向键/切格；
  - 未提交文本进每格草稿缓存 `pendingValues`，判定回来、窗口变窄、滚动导致可见行变化时，
    正在组词的 input 节点与其草稿都不会被重建或覆盖（焦点行与组词行即使滚出视口也保留 DOM）；
  - 组词结束显式提交后，文本只落到原本编辑的窗框/测点，不会串格。
- 撤销（`Ctrl/Cmd+Z` 或按钮）只弹撤销栈顶那一次手工改动（读数或说明），立即单测点重判，
  其他测点刚得到的判定原样保留。

### 3. 公差版本、更正不被晚到结果覆盖、旧报告可核对

- 公差集带版本与 `active/voidedAt`。作废后旧判定不删除，界面标注「旧公差·已作废」；
  已确认报告内嵌**公称值与上下限快照**，自包含、永久可打开核对。
- 每次整批运行发起时拍下 `seq` 与读数快照（`src/core/store.ts`）。结果回来时逐条校验：
  读数已更正或该点已被更晚的运行/手工重判，则该条**跳过不写入**。
  界面「结果延迟 ms」可模拟旧批次晚回来，端到端用例验证更正值得以保留。
- 报告确认是事务性校验：全部条目必须同属一套公差、每条判定快照必须与当前读数一致，
  任一不符就拒绝确认并给出测点号。

### 4. 50,000 条合成工单与冷开预算

- `src/core/synthetic.ts` 用确定性 PRNG（固定 seed）生成：200 个窗框 × 250 测点 = 50,000 条，
  5 个型号循环制造「同型号不同编号」，约 8% 缺测、10% 贴限、8% 带更正前后两版读数。
- 冷开只加载 24 条内嵌微型样例，单条复核立即可用；5 万工单、worker、批量导入页、报告页
  全部动态 `import()` 懒加载。
- 实测冷开传输（gzip，见 `npm run size`）：**约 11–12 KiB**（限值 150 KiB）。
  `docs/perf-snapshot/cold-start-requests.json` 记录冷开实际只请求 HTML + 主 JS + 主 CSS。

### 5. 4× 降速性能与可复查交付物

Playwright 经 CDP `Emulation.setCPUThrottlingRate({rate:4})` 做 4 倍处理器降速，
切格耗时从按键到双 rAF 后焦点框实际绘制停表。最近一次结果（`docs/perf-snapshot/`）：

| 场景 | 样本数 | P95 | 限值 |
|---|---|---|---|
| 50,000 条整批判定期间切格 | 120 | **30.1 ms** | 100 ms |
| 换一套公差重新判定期间切格 | 118 | **33.4 ms** | 100 ms |

交付物：

- `public/reports/old-report.json` / `new-report.json`：各 50,000 条的新旧报告，
  旧报告按后被作废的 v1 公差确认（43,090 正常），新报告按更严的 v2 公差（30,307 正常），
  复现「整批显示通过、实际一半依据已作废公差」；新报告附更正测点与过期防护元信息。
- `public/reports/README.md`：报告生成摘要与口径说明。
- `docs/perf-snapshot/`：冷开请求清单与两份切格性能快照。
- `perf-results/`（gitignore）：每次 `npm run perf` 的原始指标与 Playwright JSON 报告。

## 目录结构

```
src/
  core/            纯领域层（无 DOM 依赖，可单测）
    units.ts       整数微米换算、含端点判定、显示格式化
    engine.ts      单条/批量判定纯函数（主线程与 worker 共用）
    store.ts       状态容器：撤销栈、seq 过期防护、公差版本、报告确认
    synthetic.ts   确定性 50,000 条合成工单与冷开微型样例
    judge.worker.ts 整批判定 worker
  ui/
    grid.ts        虚拟化网格 + IME 草稿保护 + 键盘导航
    review-view.ts 单条复核主视图
    import-view.ts 批量 CSV 导入（懒加载）
    reports-view.ts 报告核对（懒加载）
    batch-runner.ts worker 编排与可模拟延迟
tests/             Vitest 单元测试
perf/              Playwright 端到端与性能测试
scripts/           报告生成、体积核查
public/reports/    新旧两份已确认报告（交付物）
docs/perf-snapshot/ 性能与冷开快照（交付物）
```

## 关键设计决策

- **整数微米为唯一判定事实源**：浮点只在输入解析与输出格式化时出现，杜绝 0.1+0.2 类误差与舍入改判。
- **seq + 读数双快照**：无锁单页环境下用单调序号替代事务版本号，晚到批次天然幂等且可逐条丢弃。
- **微任务批处理 emit**：store 的多次变更合并为一次视图刷新，配合虚拟滚动把主线程占用压到毫秒级。
- **无框架**：冷开 gzip 约 12 KiB 的预算下，手写发布/订阅 + 虚拟表格比引入框架更可控。
