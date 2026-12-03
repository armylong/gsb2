# 语听工坊 · Vue 3 + TypeScript 可复用试听控件示例

课程示例网页：在词语课与例句课两张本地课页里加入短语音试听，
另附一个「本地演练」页。所有声音都由 **Web Audio 程序合成的小样音**
（每个高亮词句对应一个带包络的短音），并用一张**假时间表**模拟
「有的声音准备得慢」「有一个样音读不出」。**不需要麦克风，也不需要任何外部音频文件。**

## 快速开始

```bash
npm install
npm run dev        # 本地开发，默认 http://127.0.0.1:5173
npm run build      # vue-tsc 类型检查 + 生产构建到 dist/
npm run preview   # 预览生产构建
npm test           # 运行管理器状态机单元测试（Vitest，8 个用例）
npm run typecheck  # 仅类型检查
```

路由使用 hash 历史（`#/`、`#/words`、`#/sentences`、`#/drill`），
构建产物（`base: './'`）放到任意静态目录都能直接打开。

## 页面

| 路由 | 页面 | 内容 |
| --- | --- | --- |
| `#/` | 课程首页 | 三页入口、键盘说明、需求行为对照、竞态演示入口 |
| `#/words` | 词语课（课页 1） | 7 条词语读音同屏；含 1.8s / 3.2s 两条慢准备样音与 1 条恒失败的损坏样音「尴尬」 |
| `#/sentences` | 例句课（课页 2） | 2 个例句组共 5 段；每段可单独试听，也可「从头依次放」；逐词标亮 + 可拖动进度 |
| `#/drill` | 本地演练 | 固定三段顺序听力；第 2 段首次读取必失败，队列自动跳过并继续第 3 段，失败段可单独重试 |

## 需求对照

1. **多条同屏、只响当前一条**：全局唯一的 `AuditionManager` 单例持有全部运行期状态；
   每次切换先 `stopAll()` 止住旧声音并停掉旧时钟，再开启新会话。每条样音的
   按钮图标、进度、`playing/paused/loading/error/ended` 状态都来自同一份响应式
   `ClipRuntime`，切走的播放中条目自动停在当前位置（按钮变为「播放」、进度保留）。
2. **例句分段与连读、标亮对齐**：每段有确定性的 token 时间轴（`src/audio/library.ts`）。
   管理器用 40ms 虚拟时钟推进 `position`，越过 token 起点时同时做两件事——
   触发合成音、更新 `tokenIndex` 高亮，因此声音与标亮同源。暂停、拖动
   （`seek` 重算 `tokenIndex` 与下一个待触发 token）、拖到段尾边界、
   主动跳到另一段，高亮都与实际位置一致；队列模式下段自然结束自动进入下一段。
3. **假时间表竞态与失败**：`FakeAudioLoader` 按 `prepareMs` 延迟兑现，
   `fail` / `failFirstAttempt` 的样音拒绝。每次播放有单调递增的 `sessionSeq`，
   异步加载回来若世代过期（用户已连点到别的条目），只把样音标记为 `ready`，
   **绝不开播**——连点「早晨 → 图书馆 → 美味」时，最晚到的两条慢样音不会突然响。
   失败进入 `error`，按钮变为「重试」，也可以直接改听其他条目；
   首页和词语页提供「自动连点三条」演示按钮。
4. **同一试听多个控制面即时同步**：列表行内 `AuditionButton`、列表顶部
   `ActiveClipBar`、展开说明里的 `AuditionPlayer`（大按钮 + 进度 + 标亮）、
   以及跨页常驻的底部 `PlayerDock`，全部绑定同一个管理器状态，
   任一边操作其余立即更新。折起说明只是卸载面板 UI，状态与声音在管理器中；
   翻页后底部播放条仍在，能看出「播放中 / 已暂停」，回到页面按钮状态正确；
   组件挂载时不自动播放，所以回来不会播两次。
5. **键盘与生命周期清理**：
   - `Space` / `K`：播放/暂停当前选中条目（焦点在按钮上时交给原生激活，避免双触发）；
   - `↑` / `↓`：在本页词句间切换，等价于点击并把焦点移到对应按钮（例句页会自动展开目标组）；
   - `Tab` + `Enter/Space` 可操作所有控件；进度条聚焦后 `←/→` 微调；
   - 所有按钮的 `aria-label` 都是「动作 + 对应词句」，例如
     「暂停例句『周末的早晨』第 2 段『我先喝一杯温水，再去公园散步。』」。
   - 管理器的 tick、队列自动跳转定时器全部登记；点右上角「退出课程」调用
     `closeCourse()`：停声、清 interval/timeout、取消假加载定时器、
     递增世代号使所有在途回调失效。此后倒计时与晚到加载都不可能触发新声音；
     「重新进入课程」复位全部状态。
6. **本地演练**：`#/drill` 用与课程页相同的队列机制跑 `drill-1 → drill-2 → drill-3`，
   第 2 段第一次加载失败后记录错误、850ms 后自动续听第 3 段，事件时间线可见全过程；
   点第 2 段卡片按钮重试，第二次尝试成功。全程无麦克风、无音频文件。

## 架构

```
src/
├─ audio/
│  ├─ types.ts        # ClipDef / ClipRuntime / QueueState / SynthBackend
│  ├─ library.ts      # 课程数据 + 确定性 token 时间轴构建（词语/例句/演练）
│  ├─ loader.ts       # FakeAudioLoader：可取消的假准备延迟与失败注入
│  ├─ synth.ts        # WebAudioSynth（程序合成）+ FakeSynth（测试记录）
│  ├─ manager.ts      # AuditionManager 单例：状态机、会话世代、虚拟时钟、队列、清理
│  └─ manager.test.ts # 8 个 Vitest 用例（竞态/失败续听/拖动对齐/关闭清理）
├─ components/
│  ├─ AuditionButton.vue  # 唯一按钮控件（所有控制面复用，aria-label 指名词句）
│  ├─ AuditionPlayer.vue  # 展开说明里的完整播放器（按钮+进度+标亮+状态）
│  ├─ ProgressSeek.vue    # 可拖动进度（暂停态也可拖）
│  ├─ TokenLine.vue       # 逐词/逐块高亮 + aria-live
│  ├─ ActiveClipBar.vue   # 列表顶部当前条目条
│  ├─ PlayerDock.vue      # 跨页常驻底部播放条
│  └─ KeyboardHints.vue
├─ composables/useListKeyboard.ts  # ↑/↓ 列表切换 + 焦点移动
├─ pages/             # HomePage / WordsPage / SentencesPage / DrillPage
├─ router.ts          # hash 路由
├─ App.vue            # 顶栏导航、全局快捷键、关闭屏、PlayerDock
└─ styles.css         # 响应式主题（含 reduced-motion 与移动端两行顶栏）
```

关键设计：**声音与高亮共用一条虚拟时间轴**。管理器不直接按音频时钟调度整段，
而是在播放 tick 中按 `position` 越过 token 起点时调用合成器发出该词的短音，
因此不存在「音频时钟与界面时钟漂移导致标亮错位」的问题；暂停/拖动/切换时
`stopAll()` 立即止住已排队的振荡器。

## 已验证

- `npm test`：8/8 通过，覆盖
  - 连点三条时两条晚到慢加载不发声、旧条目转为 `ready` 且之后可正常播放；
  - 恒失败样音的 error / 重试 / 改听；
  - 演练队列第二段失败后自动跳过、第三段完整播放，重试第二段成功；
  - 队列失败的自动跳转定时器在 `closeCourse()` 后被取消；
  - 暂停保留位置、`seek` 后 `tokenIndex` 与 DOM 高亮一致、拖到边界再继续走结束逻辑；
  - 关闭后晚到加载不发声、重开可播放、`resetClips` 清队列。
- `npm run build`：`vue-tsc --noEmit` 与 Vite 构建均通过。
- 另用 Playwright + 系统 Chromium 对开发服务器做了 50 项端到端检查
  （渲染、竞态、失败/重试、三处控制面同步、真实键盘事件、跨页状态延续、
  拖动高亮文案、演练全流程、退出清理、零控制台错误），全部通过；
  并在 390px 视口核对了移动端布局与横向溢出。

## 可调整的模拟参数

在 `src/audio/library.ts` 中每条样音可设置 `prepareMs`（假准备耗时）、
`fail: true`（恒失败）或 `failFirstAttempt: true`（仅首次失败，用于演练第二段）；
token 的音高/时长由 `buildTokens()` 按文本块自动生成，也可手工指定。
