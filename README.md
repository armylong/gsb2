# 虚构浮雕展页 · 三输入路径讲解

一个纯静态展页：三个浮雕部位（山峦纹样 / 人物队列 / 水波纹带），分别支持
**鼠标指针、键盘、触屏** 三条路径打开同一份讲解，并把每个部位资源的
「准备阶段」与「真正使用阶段」做成可观测状态，配套真实 Chrome 端到端测试。

## 目录结构

```
web/                  展页本体（无构建、无框架）
  index.html          概要 + 三个热点 + 讲解面板 + 资源状态条
  styles.css
  app.js              状态机：dwell 预取 / 去重 / 竞态保护
  api/parts/*.json    三个部位各自的独立讲解资源
server/server.js      本地静态服务器，API 支持 ?delay=ms 模拟弱网，请求逐行落日志
test/
  helpers.js          puppeteer-core 启动系统 Chrome、请求采集、触屏模拟
  mouse.test.js       T1–T4
  keyboard.test.js    T5–T7
  touch.test.js       T8–T10
  race.test.js        T11–T14
  run-all.js          测试入口，输出 test-results/report.json
  screenshot.js       三阶段截图（概要 / 预取就绪 / 打开）
```

## 运行

```bash
npm install          # 只装 puppeteer-core，不下载浏览器
npm test             # 起服务 + 真实 Chrome 跑 14 个用例
node test/screenshot.js
HEADED=1 npm test    # 有头模式，可直接观察操作过程
API_DELAY=800 npm test   # 调整模拟网络延迟（毫秒）
```

浏览器使用系统安装的 Google Chrome（`/Applications/Google Chrome.app`），
可用 `CHROME_PATH` 覆盖。

## 三条输入路径与状态机

每个部位独立状态：`idle → prefetching → ready → opening → open`（出错为 `error`），
状态变化实时反映在页面底部状态条与 `window.__exhibit` 观测接口上。

| 输入 | 准备阶段 | 真正打开 | 防误触 |
|---|---|---|---|
| 鼠标 | 进入热点停留 300ms 触发预取，离开即取消停留 | click | 快速划过不满 300ms 不发任何请求 |
| 键盘 | 无（Tab 只移动焦点） | Enter / Space 触发原生 click | 焦点移动、失焦都不请求不收起 |
| 触屏 | 无（`pointerenter` 不安排预取） | tap 触发原生 click | 从热点起手滑动识别为滚动，不展开 |

### 两个关键不变量

1. **请求去重**：每个部位至多一份网络请求。in-flight 的 `Promise` 被复用，
   完成后写入缓存；重复点击、预取与点击交错都不会产生第二份。
2. **最后选择胜出**：每次打开分配单调递增的 `openGeneration`，过期异步结果
   在渲染前被丢弃（记录 `render:stale-discarded` 事件），面板永远显示用户最后选择的部位。

预取只做「准备」，任何情况下都不会自动展开面板。

## 用例与验收对应

| 用例 | 覆盖要求 |
|---|---|
| T1 停留预取→点击零等待 | ②准备/使用两阶段可观测；预取不自动展开 |
| T2 无意划过 | ③鼠标经过不产生下载/展开；⑤额外下载统计 |
| T3 取消停留 | ③取消后无请求、无错误状态 |
| T4 鼠标切换部位 | ①不同部位同一份说明、可切换 |
| T5 Tab 仅移动焦点 | ③键盘焦点不预取/不展开 |
| T6 Enter 打开·失焦安全 | ①键盘路径；③移动焦点/失焦无误动作 |
| T7 Space 切换 | ①键盘切换另一部位、ARIA 正确 |
| T8 触屏滚过 | ③触屏滚动不预取/不展开 |
| T9 触屏 tap 打开 | ①②触屏按下才下载 |
| T10 触屏切换 | ①触屏切换另一部位 |
| T11 加载中改选 | ④交错时最后选择胜出、过期结果丢弃 |
| T12 重复点击 | ④重复点击不增加资源份数 |
| T13 预取在途即点击 | ④在途请求复用、无第二份下载 |
| T14 快速往返切换 | ④请求各一份、最终结果正确 |

## 产出指标

`test-results/report.json` 含每个用例的请求清单、首次正确显示耗时、
预取各阶段耗时（dwell 等待 / 纯 fetch / 总准备时间），以及
「无意经过产生的额外下载」汇总（T2/T3/T5/T8 预期请求数为 0）。
