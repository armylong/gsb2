# 离线档案预览台（Archive Preview Console）

用 TypeScript + Vite 实现的离线档案审查工作台：一次把两份带高精度表的手册并排打开，
两栏的**显示比例、滚动位置、选中页码、下载生命周期**完全独立；普通正文随档案清单即时可读，
高精度表原图只在对应档案的表页被实际查看时才请求，切页/关窗立即中止下载，慢网与临时失败
可自动重试且互不影响；窗口尺寸变化与浏览器历史往返后回到原位置，表格占位固定不产生布局偏移。

本仓库同时附带**固定规模夹具**、**真实浏览器功能验证**与**性能基准**脚本，所有结论均可复跑。

## 快速开始

```bash
npm install
npm run fixtures     # 生成/重建固定夹具（产物已随仓库提交，通常无需执行）
npm run build        # tsc 类型检查 + Vite 生产构建到 dist/
npm start            # 启动零依赖静态服务器并打开 http://127.0.0.1:4317
```

也可以用任意静态服务器托管 `dist/`（资源使用相对路径，支持子目录部署；应用使用 hash 路由）。

> 验证/基准脚本使用 `playwright-core` 驱动本机真实 Chrome：
> macOS 自动查找 `/Applications/Google Chrome.app`，Linux 查找 `google-chrome/chromium`，
> 也可用 `CHROME_PATH=/path/to/chrome` 覆盖。无需下载 Playwright 浏览器。

## 直达地址（hash 路由）

| 用途 | 地址 |
| --- | --- |
| 默认双栏并排（A 数控铣床手册 + B 频谱分析仪规程） | `http://127.0.0.1:4317/#/compare/manual-cnc-milling/manual-spectrum-analyzer` |
| 仅读 A 档案（单份直达） | `http://127.0.0.1:4317/#/doc/manual-cnc-milling` |
| 仅读 B 档案（单份直达） | `http://127.0.0.1:4317/#/doc/manual-spectrum-analyzer` |
| 查询参数形式 | `#/compare?left=manual-cnc-milling&right=manual-spectrum-analyzer` |

窗格头部的「单份直达」链接会把当前档案带入单份视图；顶栏「并排审查」返回双栏。
浏览器前进/后退在这些路由间切换，阅读位置由按档案 id 保存的状态仓库恢复。

## 对照需求的实现要点

1. **双栏独立 + 单份直达**：`src/ui/Workbench.ts` 管理两个 `PaneView` 槽位；
   每个 `PaneView`（`src/ui/PaneView.ts`）持有自己的页码、缩放模式/比例、
   每页归一化滚动比、`AbortController` 与表格加载状态。状态键是档案 id
   （`src/state/ViewStateRegistry.ts`，内存 + sessionStorage），不是窗格位置，
   因此 A 栏缩放永远不会写进 B 栏；关闭后重开同一档案原样恢复。
2. **正文先行、高精度表按需取**：打开档案只请求 `archives/index.json` 与
   `<id>/manifest.json`（全部中文正文与表格尺寸/行列元数据）。8 张
   `2600×1800` PNG 仅在 `renderCurrentPage()` 渲染到 `kind:'table'` 页时，
   由 `src/net/TableLoader.ts` 经 `fetch` 流式获取并转 Blob 展示；
   纯正文路径的网络请求中 `/tables/*.png` 数量为 0（由 V1/A1 断言守护）。
3. **慢网与临时失败隔离**：每次表加载有独立 `AbortSignal`，切页/关窗联动中止
   fetch 与退避定时器；网络中断、429、5xx 按 300/600/1200ms 退避最多 4 次尝试，
   4xx 等永久错误进入错误态并提供「重新加载本表」。成功 Blob 进入会话缓存，
   重开/回页零新请求。每个窗格的控制器互不共享，V4/V5/V6 用路由延迟与
   `abort/503` 注入验证了关闭中止、重试成功、跨栏无干扰与缓存复开。
4. **尺寸变化与历史返回复位、布局稳定**：缩放以书页设计宽度 820px 为基准，
   缩放后用「同一书页点锚定视口中心」避免跳动；滚动位置按
   `scrollLeft/(scrollWidth-clientWidth)` 归一化并按页保存，
   `ResizeObserver` 在视口变化后按比例复位。表格框在图片到达前就用
   `aspect-ratio: 2600/1800` 预留尺寸，配合 `scrollbar-gutter: stable`，
   实测表格加载累计 CLS ≈ 0.0013。
5. **真实浏览器实测**：
   - `npm run verify`：46 项行为/韧性断言（真实 Chrome + 路由故障注入，
     覆盖纯正文零表请求、双栏缩放/翻页独立、尺寸变化与历史返回复位、
     慢下载中止、临时失败重试、持续失败手动恢复、单份/未知路由、CLS、
     以及顺序浏览全部 8 张表），结果写 `bench/results/verify-latest.json`；
   - `npm run bench`：固定规模下测量资源总量、首个输入呈现时间、FP/FCP、
     8 张表逐张呈现耗时、关闭后 3 秒后台活动、重开缓存请求、在途下载中止，
     产出 `bench/results/latest.json` 与 `bench/results/report.md`，
     并保存三张截图到 `bench/results/`；
   - 实测数据与复现步骤见 [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md)。

## 目录结构

```
repo/
├── index.html
├── package.json / tsconfig.json / vite.config.ts
├── src/
│   ├── main.ts                 # 入口
│   ├── config.ts / types.ts / perf.ts / debug.ts / router.ts
│   ├── styles.css
│   ├── data/ArchiveRepository.ts
│   ├── net/activity.ts         # 下载活动台账（顶栏指示器 + 测试钩子）
│   ├── net/TableLoader.ts      # 按需 fetch / 中止 / 退避重试 / Blob 缓存
│   ├── state/ViewStateRegistry.ts
│   └── ui/Workbench.ts · PaneView.ts · pageRenderer.ts · dom.ts
├── public/archives/            # 固定夹具（由脚本生成并提交）
│   ├── index.json
│   ├── manual-cnc-milling/      # 16 页 + 4 张 2600×1800 表 PNG + manifest
│   └── manual-spectrum-analyzer/
├── scripts/
│   ├── make-fixtures.mjs       # 零依赖确定性夹具/PNG 生成器
│   ├── serve.mjs               # 零依赖静态服务器
│   ├── verify.mjs              # 功能与韧性断言（Playwright + 真实 Chrome）
│   ├── benchmark.mjs           # 性能与后台活动基准
│   └── lib/harness.mjs        # 浏览器/服务器/网络台账辅助
├── bench/results/              # 基准与验证产物（JSON/MD/截图/夹具规模证据）
└── docs/PERFORMANCE.md         # 实测报告（含复现命令与结论）
```

## 夹具固定规模

- 2 份虚构中文手册，各 16 页（封面/目录/正文/4 个表页）。A 手册表页在第 5、8、11、13 页（0-based `[4,7,10,12]`），B 手册在第 5、8、10、12 页（0-based `[4,7,9,11]`）；权威索引由生成器写入 `bench/results/fixture-scale.json`，运行时也通过调试钩子 `pane.tablePages` 暴露。
- 8 张高精度表 PNG 全部 `2600×1800`（RGB），表格逻辑规模固定为 5–12 列、26–44 数据行；
  图像由内置 5×7 点阵字体与种子化确定性数据绘制，同脚本重复运行逐字节一致，
  字节数与 sha256 记录在 `bench/results/fixture-scale.json`。

这是一个纯前端、无外部服务、无运行时第三方依赖的离线应用；所有数据与图片均在仓库内。
