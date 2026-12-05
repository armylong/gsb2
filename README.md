# 内嵌练习容器（Vue + TypeScript）

一篇文章里嵌多个独立的练习页。每个框只按**自己的**内容留高：内容变长就长、变短就短，
两个框互不影响；窗口变窄、文字换行、示意图晚到，都会重新量高；真超过上限时停在
上限，滚动只在出问题的那个框内发生。

所有练习页都是本仓库的本地页面，不连接任何外部站点。

## 运行

```bash
npm install
npm run dev        # 打开 http://localhost:5173/
```

示例文章在 `/`（`index.html`），本地对照实验在 `/lab.html`。
构建与预览：`npm run build && npm run preview`。

```bash
npm test           # 单元测试（高度稳定算法、消息校验）
npm run typecheck  # vue-tsc
npm run test:e2e   # Playwright 端到端（会自动 build + preview）
```

## 六个要求的落点

| 要求 | 在哪里看 |
| --- | --- |
| 1. 一篇文章嵌两个练习页；一个展开答案变长、一个换内容变短；各自留高互不影响 | 首页的练习 A（阅读理解，展开答案变长，还能“稍后插入示意图”）与练习 B（词汇快答，“换一题”会移除提示块而变矮） |
| 2. 窗口变窄、文字换行、晚到示意图也更新；可设高度范围；超上限仍可在框内滚到底 | 练习 A/B 的 `min-height`/`max-height`；练习 E 故意设成 `max-height=360`，页脚显示原始内容高度与封顶值 |
| 3. 原位切换练习；旧页面晚到的送高不能改新框；另一个内嵌页也不能改错框；能看到采用了哪个练习报的数 | 演示控制里的“在原位切换练习 A/B”和两个冒充按钮；每个框页脚的“高度 … · 某练习（实例 …）” |
| 4. 一直未就绪 + 就绪后重载两种状态，可原位重试，等待时留合适占位，正文不跳 | 练习 C（永远不就绪，超时显示“未就绪”卡片，可原位重试后恢复）与练习 D（就绪后自动重载，也可手动重载） |
| 5. 来回调宽度不闪动；键盘可进入练习、操作答案、再回到正文 | 高度采用前有稳定窗口（`settleMs`）和抖动容差（`tolerance`），见 `src/frame-metrics.ts`；练习内按 `Esc` 或点“继续阅读”，外层把焦点放到下一段正文 |
| 6. 同页两个不同高度的框，快速换内容、调宽度后仍各自正常；纯本地 | `/lab.html` |

## 关键实现

### 通信协议（`src/protocol.ts`）

- 宿主每挂载/切换/重试一次就生成一个新的 `instanceId`，通过 URL hash 传给练习页
  （`#ex=…&ho=<宿主 origin>&host=<宿主路径>`）。
- 练习页通过 `src/exercise-sdk.ts` 的 `window.parent.postMessage` 上报：
  `exercise:height`（内容高度）、`exercise:status`（loading/ready/error）、
  `exercise:exit`（请求把焦点交回正文）。
- 所有消息带 `channel: 'embedded-exercise'` 与版本号，避免把 HMR、其他控件的
  postMessage 混进来。

### 为什么“旧页面的送高”和“改错框”不会发生（`src/components/ExerciseEmbed.vue`）

一个框收到消息时要同时满足两条：

1. `event.source === 本框 iframe 的 contentWindow` —— 另一个框的窗口永远不匹配，
   所以 B 不可能改 A。
2. 消息里的 `instanceId` 等于本框**当前**挂载的实例号 —— 切换/重试时旧实例号会被
   记进退役表，它再送来的高度一律走“忽略”分支，并在页脚的“已忽略 …”里显示。

这里不能只靠 `event.source`：iframe 换 URL 后 WindowProxy 可能还是同一个，旧页面
迟到的消息只能靠实例号识别。演示里的两个冒充按钮就是专门用来验证这两条：让 A 的
当前页用 A 的退役实例号发 900px、或用 B 的当前实例号发 700px，两者都应被丢弃。

### 为什么不会在两档高度间闪动（`src/frame-metrics.ts`）

`HeightSettler` 的规则：

- 第一次量到的值立刻采用（避免空白）；
- 之后的变化必须先**连续稳定 `settleMs`**（默认 140–160ms）才采用；
- 小于 `tolerance`（默认 2px）的变化视为抖动；
- 任何时刻都夹在 `[minHeight, maxHeight]` 内；原始值超过 `maxHeight` 时，框停在上限，
  `rawHeight` 与封顶值同时显示，练习自己的滚动条可以拉到最底。

`ResizeObserver` + `window.resize` + `document.fonts.ready` + `load` 共同触发练习页
重测；宿主侧再把“上报”收敛成上述稳定窗口，所以拖动窗口边缘不会让框跟着抖。

### 状态与占位

- 练习页应在上线后调用 `session.setStatus('ready')`。宿主在 `readyTimeoutMs` 内没
  收到，就把状态标成“未就绪”并显示原位重试。
- 首次测量前，框按 `placeholderHeight` 留位（同样会夹进高度范围），所以正文不会因为
  练习还没量好而塌成 0 或被顶开。
- 重试与切换都保留上一次采用的高度作为临时值，直到新内容量出结果。

## 用在自己的文章里

```vue
<script setup lang="ts">
import ExerciseEmbed from '@/components/ExerciseEmbed.vue'
</script>

<template>
  <!-- 练习页放在 public/ 或同样由本项目托管，src 用相对/绝对路径即可 -->
  <ExerciseEmbed
    src="/exercises/answer.html"
    title="阅读理解 · 湿地的作用"
    :min-height="200"
    :max-height="720"
    :placeholder-height="300"
    :ready-timeout-ms="4000"
    @adopt="(e) => console.log('采用了', e.height, e.source)"
    @ignore="(e) => console.log('忽略了', e.instanceId, e.height, e.reason)"
  />
</template>
```

练习页侧只需两步：

```ts
import { connectExercise } from '/src/exercise-sdk'
const session = connectExercise({ root: document.querySelector('#content')! })
// 交互就绪后：
session.setStatus('ready')
// 用户想回到正文时：
session.exit('next')
```

练习页的注意事项：不要给 `body`/根元素设固定高度或 `100vh`；高度应当是自然的
内容高度。示例页的纵向内边距放在被测量的根元素 `#content` 上，避免 body 内边距
被额外计入。

## 目录

```
src/
  components/ExerciseEmbed.vue  容器组件（留高、状态、重试、键盘回焦）
  protocol.ts                   消息类型、校验、hash 引导
  exercise-sdk.ts               练习页侧 SDK
  frame-metrics.ts              高度稳定/夹取算法（有单元测试）
  identity.ts                   实例号与退役表
  embed-types.ts                对外类型
  ArticleDemo.vue               示例文章（首页）
  LabDemo.vue                   本地对照实验（/lab.html）
exercises/                      本地练习页（answer/quiz/slow/reload）
tests/unit/                     高度算法与协议校验
tests/e2e/                      Playwright 端到端
```
