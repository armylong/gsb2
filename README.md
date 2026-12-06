# 无障碍状态消息播报练习页

给做无障碍页面的同事准备的本地课件：在普通桌面浏览器里用键盘 + 读屏，
核对后台到达的状态消息如何通过页面**真实的 live region** 播报，同时焦点始终
停留在正在操作的控件上。

## 启动

```bash
npm install
npm run dev        # 开发：http://127.0.0.1:5173
# 或
npm run build && npm run preview
```

## 这个练习覆盖什么

页面上有三类后台消息、两个真实状态区域：

| 消息类型 | 进入的区域 | 播报行为 |
| --- | --- | --- |
| 普通提示 info / 进度 progress | `role="status"`（polite） | 排队，同批多条合并成一次 |
| 紧急错误 error | `role="alert"`（assertive） | 立即插播，不等普通队列 |

引擎规则（`src/announcer/AnnouncerEngine.ts`，纯 TS、不依赖 DOM）：

1. **同批合并**：同一任务内一口气到达的普通消息合并为一次 polite 播报；
   急错误不参与合并，逐条走 alert 立即发出。
2. **进度去重**：同一操作（`operationId`）相同文本的进度不重复播报。
3. **终态防覆盖**：操作完成或失败（`terminal`）后，迟到的旧进度一律丢弃，
   不会盖过完成/失败提示；同批里被终态覆盖的进度也按过期处理。
4. **操作间隔离**：相同句子来自不同操作时各自独立播报（去重只在同一操作内）。
5. **作用域暂缓**：打开子面板后只播报 panel 作用域消息，主页面消息暂缓；
   关闭面板回到主页面后，暂缓消息重新走完整判定（过期/去重/合并）再补播。

## 页面结构

- `src/announcer/` — 播报引擎、类型、React 绑定 hook
- `src/components/LiveRegions.tsx` — 屏幕外但读屏可访问的真实 live region
- `src/components/StatusMirror.tsx` — 状态区域的画面镜像（`aria-hidden`，避免读两遍）
- `src/components/LogPanel.tsx` — 发送记录区（`inert`，对读屏完全安静、不抢焦点）
- `src/components/SubPanel.tsx` — 标准 dialog 模式的子面板
- `src/components/ControlPanel.tsx` — 手动触发各类消息的按钮
- `src/components/DemoPlayer.tsx` + `src/demo/script.ts` — 14 步交错操作演示
- `scripts/smoke.ts` — 引擎规则断言（Node 直跑）
- `scripts/e2e-check.mjs` — 无头 Chrome 端到端核对

## 键盘 + 读屏核对步骤（短版）

1. 开读屏（Win 用 NVDA，macOS 用 VoiceOver：`Cmd+F5`），`Tab` 到
   “一口气来三条普通提示”按钮按 `Enter`：三句合并为一次播报，焦点不离开按钮。
2. 触发“普通提示中插入急错误”：普通提示进 polite，错误经 alert 立即插播。
3. 触发“读取（成功/失败）”：进度逐条播报，重复值安静（记录显示“重复去重”），
   完成/失败后迟到的旧进度不发声（“过期丢弃”）。
4. 打开子面板（焦点进入“关闭”按钮），面板期间主页面消息完全安静；
   `Esc` 关闭，焦点回到打开按钮，暂缓的主消息此时补播。
5. 不开读屏也能核对：直接看“发送记录”的到达时间、处理结果和实际写入区域。

## 只看记录跑一遍（不用读屏）

1. 点右侧“自动播放全部”或反复点“逐步推进”，走完 14 步剧情。
2. 在“发送记录”里依次应能看到：已合并 → 直接播报 → 重复去重 →
   过期丢弃 → 暂缓 → 界面切换后补播，每行都写明实际写入的区域（polite/alert/—）。
3. “从头重放”清空全部引擎状态与记录，可重复练习。

## 测试

```bash
npx tsx scripts/smoke.ts                      # 引擎 16 项规则断言
npm run build && npm run preview -- --port 4173 --strictPort &
node scripts/e2e-check.mjs                    # 无头 Chrome 22 项端到端断言
```

说明：无头 Chrome 没有真实窗口焦点，会在帧末把焦点重置给 body，这是 headless
环境特性而非应用缺陷；E2E 通过监听触发按钮的 `focus()` 调用确定性验证焦点归还，
有头桌面浏览器里第一次 `focus()` 即稳定。
