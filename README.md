# 会场双屏提词（Vite + 真实 Chrome 双窗口验收）

同一份虚构演说《在光里相遇——星穹剧场落成演说》，两个**职责分离的本地入口**：

| 入口 | 地址（`npm start` 后） | 职责 | 代码边界 |
| --- | --- | --- | --- |
| 台前提词页 | <http://127.0.0.1:8787/stage.html> | 全屏滚字、读词线、当前段高亮、速度/连接状态 HUD；只滚字，没有任何编辑控件 | `stage.html` + `src/stage/`，构建产物只有 `stage-*.js` + 共享 `protocol-*.js` + `stage-*.css` |
| 后台操作台 | <http://127.0.0.1:8787/backstage.html> | 改段落/标题并确认推送、上一段/下一段/跳段、连续调速度、播放暂停、下一段预览、同步日志 | `backstage.html` + `src/backstage/`，编辑器标记 `window.__BACKSTAGE_ONLY_EDITOR__` 只存在于 `backstage-*.js` |
| 总导航 | <http://127.0.0.1:8787/> | 两个入口的静态卡片导航，不加载业务代码 | `index.html` |

> 解决的老问题：以前两边共用同一个大入口，台前一打开就把编辑器代码吃进来。
> 现在 Vite 多页构建的模块图互相独立：**台前页面从头到尾不会请求 backstage/editor 资源**，验收脚本用 CDP 全量网络审计 + 运行时全局标记 + 产物静态审计三重确认。

## 快速开始

```bash
npm install
npm run build      # vite 多页构建到 dist/
npm start          # 构建并启动本地同步服务（http://127.0.0.1:8787）
```

然后在两台机器（或同一台机器的两个 Chrome 窗口）分别打开：

- 台前机器：`http://<服务器IP>:8787/stage.html`
- 后台机器：`http://<服务器IP>:8787/backstage.html`

> 本机访问用 `127.0.0.1`。若要让会场另一台机器访问，用 `PORT=8787 HOST=0.0.0.0 npm run server`，
> 并把两个入口 URL 里的 `127.0.0.1` 换成本机局域网 IP（WebSocket 会按页面 host 自动连接）。

开发模式（热更新）：

```bash
npm run server     # 终端 1：同步服务 + 状态持久化，默认 8787
npm run dev        # 终端 2：Vite dev server，5173；/ws 已代理到 8787
# 打开 http://127.0.0.1:5173/stage.html 与 /backstage.html
```

## 台前冷开与离线默认稿

台前构建产物**内置同一份虚构讲稿**（`shared/default-speech.js`），页面脚本一执行就同步首渲，
不等待网络。即使同步服务没起、网络断开，台前仍能打开并按默认速度滚字，HUD 显示
「本地默认稿 / 连接断开」；连接恢复后，服务端 `welcome` 全量快照会把它校准到后台最后确认的状态。

专门的离线冷开自检：`stage.html?local=1` —— 完全不建立 WebSocket，走纯本地模式。

## 同步模型

- 服务端（`server/server.js`，Node 内置 http + `ws`）持有**唯一权威状态**：
  `{ title, paragraphs:[{id,text}], currentId, speed, playing, revision, updatedAt }`。
- 后台的每次「确认」（讲稿提交、切段、速度、播放开关）都发到服务端；
  服务端校验后 `revision + 1`、持久化到 `runtime/state.json`（原子写），
  再向所有连接广播 `state:update`，并给提交方回 `commit:ack`。
- 所有客户端只接受 `revision` 严格更新的状态（revision 守卫），WebSocket 保证同连接消息有序，
  因此连续改稿/调速的乱序或旧消息不可能把台前闪回旧内容。
- 新连接 / 晚开 / 刷新 / 重连：服务端在连接建立时立即发 `welcome` 全量快照；
  客户端（`shared/sync-client.js`）带指数退避自动重连 + 应用层心跳看门狗。
- 台前是只读角色：服务端拒绝 stage 角色的任何提交。
- `GET /health` 看服务与在线计数；`GET /api/state` 看当前权威状态。

### 防闪回 / 速度连续性的实现要点

- 段落以 `id` 为 key 做最小 DOM reconcile：改稿只更新对应 `.cue-text` 的 `textContent`，
  不重建节点、不重置 `scrollTop`；只有段落顺序变化才重排。
- 全页只有一个 `requestAnimationFrame` 滚动写入口，每帧按
  `scrollTop += speed(px/s) * dt` 推进；速度变化只改一个标量，循环不重启、位置不跳变。
- 切段时把目标段正文首行用 260ms 缓动对齐到固定读词线（`top: 38vh`，在读滚动容器外，不随内容移动），
  对齐期间由对齐动画接管滚动，结束后恢复速率滚动。
- 台前内置遥测 `window.__stageTelemetry`：切段时序（收到→双 rAF 首帧→对齐可见）、
  应用的 revision、速度事件、10Hz 实测速度采样、当前段文本变化标记轨迹。

## 真实 Chrome 双窗口验收

```bash
npm run e2e          # = npm run build && node tests/e2e-chrome.mjs
# 想看真实窗口：E2E_HEADLESS=0 npm run e2e
# 指定 Chrome：CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run e2e
```

脚本用 `playwright-core` 驱动**系统安装的真实 Google Chrome 158**（不是 Playwright 下载的 Chromium），
启动多个独立 Chrome 实例：台前主窗口、后台窗口、晚开台前窗口、`?local=1` 冷开窗口。
覆盖：

1. 两个入口加载同一份 9 段虚构演说；
2. 台前 `?local=1` 冷开即渲染默认稿、持续滚动、不连服务、不加载编辑器；
3. 真实点击 5 次「下一段」，记录每次 **收到切段 → 首帧绘制 → 对齐读词线可见** 的毫秒延迟（min/avg/p50/p95/max）；
4. 真实键盘改稿 + 点击「确认并推送到台前」；
5. 晚开窗口恢复到后台最后确认段；Chrome 离线模拟前台掉线期间后台改稿切段，恢复网络后重连快照恢复；台前 reload 刷新恢复；
6. 16 次连续改稿（标记 `连打标记#00..#15`）+ 30ms 间隔速度风暴：
   台前 MutationObserver 记录的文本标记序列必须单调不减且 0..15 齐全（无闪回旧稿）、
   应用 revision 严格递增、滚动采样无回跳/归零；
7. 60/140/220 px/s 三档 sweep：实测中位速度单调且与设定同量级、HUD 数值一致、位移持续为正；
8. 全程 CDP `Network` 审计台前所有请求（含刷新后）+ ResourceTiming 下载量 +
   `window.__BACKSTAGE_ONLY_EDITOR__` 运行时断言 + `dist/stage.html` 引用产物的静态标记审计。

产物：

- `reports/e2e-report.md` / `reports/e2e-report.json` —— 完整报告与全部原始指标
- `reports/shots/*.png` —— 各阶段真实 Chrome 截图
- `reports/server-output.log` —— 验收期间同步服务日志

> `reports/` 与 `runtime/` 已在 `.gitignore`；报告是本地验收产物。

## 目录结构

```
├── index.html               # 两个入口的静态导航
├── stage.html               # 台前入口（只引 src/stage/main.js）
├── backstage.html           # 后台入口（只引 src/backstage/main.js，含编辑器）
├── vite.config.js           # 多页构建 + 相对 base + dev /ws 代理
├── shared/
│   ├── default-speech.js    # 虚构演说纯数据（客户端内置 / 服务种子共用）
│   ├── protocol.js          # 消息类型、状态形状、校验/钳制
│   └── sync-client.js       # WS 客户端：重连、心跳看门狗、快照恢复
├── src/
│   ├── stage/               # 台前：main.js / prompter.js（rAF 滚字+切段对齐）/ telemetry.js / stage.css
│   └── backstage/           # 后台：main.js（编辑器+控制）/ backstage.css
├── server/server.js         # 静态托管 + WS 权威状态 + 持久化 + presence
└── tests/e2e-chrome.mjs     # 真实 Chrome 双窗口验收与报告生成
```

## 手工双屏演练脚本（建议照走一遍）

1. `npm start`，在一台机器开 `stage.html`（建议 Chrome 全屏，F11），另一窗口开 `backstage.html`；
2. 后台点 5 次「下一段」，观察台前金色读词线处段落切换与高亮；
3. 拖动速度滑块从 88 拉到 240 再拉回 48，观察台前滚动快慢即时变化、位置连续；
4. 在当前段末尾输入一句话，点「确认并推送到台前」（或等 0.6s 防抖自动提交）；
5. 把台前标签页/窗口关掉再打开（或 Cmd+R 刷新），确认它回到后台当前段；
6. 拔网/关 Wi-Fi 几秒后恢复：台前显示断开横幅，重连后回到最后确认状态；
7. 台前窗口打开 DevTools → Network，过滤 `backstage`，应始终为空；
   Console 执行 `window.__BACKSTAGE_ONLY_EDITOR__` 应为 `undefined`，
   `window.__stageTelemetry.dump()` 可看全部时序指标。
