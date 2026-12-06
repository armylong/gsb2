# 课件图片说明检查台（Vue 3 + TypeScript）

面向培训课件的**图片替代说明（alt）校对练习工具**。把几张虚构知识图放进课件页面，
同时从「图注」和「不看图时听到的文字（屏幕阅读器阅读顺序）」两边检查，专门暴露
同一句话被听两遍、按钮名字变空、图片加载失败只剩文件名、图注只在别处等典型问题。

## 快速开始

```bash
npm install
npm run dev      # 开发服务器（默认 http://localhost:5173，端口被占用会自动顺延）
npm run build    # 类型检查 + 生产构建
npm test         # 引擎与导出的冒烟测试（无需浏览器，Node 直接跑 TS）
```

`npm run test:cdp` 是浏览器交互冒烟，需要先启动 `npm run dev`，再以调试端口启动 Chrome：

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --remote-debugging-port=9333 --user-data-dir=/tmp/chrome-a11y about:blank
npm run test:cdp
```

## 功能与需求对照

### 1. 四种本地练习卡片，可改同一张图的用途与配套文字

- `src/types.ts` 的 `CardPurpose`：`informative` 独立说明图、`captioned` 带图注的图、
  `linked` 链接/按钮里的图、`decorative` 纯装饰图。
- 同一张素材可被多张卡片以不同目的引用；编辑抽屉（`CardEditor.vue`）里可切换用途、
  替换素材、改链接名/图注/例外说明。
- 素材全部是内联 `data:` SVG（`src/data/mock.ts`），离线可渲染；
  素材上的「强制加载失败」开关可演示图没加载时的朗读兜底。

### 2. 原课件与阅读顺序同页对照，标注每句来自哪里

- 左栏按页面顺序渲染课件（`CourseCardView.vue`），右栏是不看图时听到的文字
  （`TranscriptPanel.vue`），每条标注**角色**（图/图注/链接/按钮）与**来源**
  （卡片单独说明 / 素材共用说明 / 图注 / 链接名 / 空 / 装饰跳过）。
- 推导规则集中在 `src/lib/engine.ts` 的 `buildTranscript`：
  - 图没加载且无 alt → 读到浏览器兜底文件名（悬空引用给「缺失素材」占位名）；
  - 链接只有图 → 链接名回落到图片说明，都没有就是空名称；
  - 图注取消「进入阅读顺序」即可演示图注只在别处；
  - 装饰图 alt 置空，整体跳过。
- 点右栏任意条目（或键盘聚焦后回车）会滚动高亮左栏对应卡片。

### 3. 空名称 / 说明重复 / 引用不存在可回到具体卡片；改共用说明前先查影响面

- `detectIssues` 产出四类问题，顶部问题条点击即定位到卡片，卡片上也有角标。
- 素材库（`AssetPanel.vue`）每个素材下列出**共用说明的跟随卡片**
  （`affectedCards`：引用该素材且没写例外说明的非装饰卡片）。
- 卡片可填写「例外说明」单独覆盖，不影响其他卡片；编辑抽屉里会提示当前是跟随还是独立。

### 4. 保存校对参照，重排后对出新增 / 消失 / 挪位

- 右栏底部「保存当前阅读顺序为参照」会快照全部朗读条目（`saveBaseline`），持久化到 localStorage。
- 之后移动卡片（↑↓）或改文字，`diffBaseline` 按稳定键 `cardId:ordinal` 比对，标记
  **新增 / 消失 / 挪位 / 未变**并给汇总数字。
- 窄屏（≤960px 双栏变单栏、≤560px 问题条与按钮自适应）与键盘走读
  （阅读条目 `tabindex=0` + 回车定位、所有控件有可见焦点环）不影响对照。

### 5. 导出独立小样与阅读顺序清单

- 「导出独立小样 (.html)」：`buildStandaloneHtml` 生成**单文件、零外部依赖、内联样式与图片**
  的 HTML，双击即可在浏览器打开，内含原课件、阅读顺序清单、问题清单。
- 「导出阅读顺序清单 (.txt)」：`buildReadingList` 生成带 UTF-8 BOM 的中文清单，
  逐条列角色、来源、所属卡片与加载失败标记。
- 内置两个开箱即见的练习：
  - **按钮名字意外变空**（c7）：按钮里只有图、链接名与说明全空且素材缺失；
  - **有用图注被读两次**（c8）：图的 alt 与图注写成同一句，阅读顺序里连续出现两遍。

## 目录结构

```
src/
  types.ts            领域类型与标签字典
  data/mock.ts        虚构素材（内联 SVG）与 9 张初始练习卡片
  lib/
    engine.ts         阅读顺序推导、问题检测、影响面、基线比对（纯函数，可单测）
    store.ts          Vue 响应式状态、编辑/重排/基线、localStorage 持久化
    export.ts         独立 HTML 小样与 TXT 清单的生成/下载
  components/
    CourseCardView.vue  单张课件卡片的拟真渲染
    TranscriptPanel.vue 阅读顺序列表（可键盘走读、基线状态标记）
    CardEditor.vue      卡片编辑抽屉（用途/素材/例外说明/图注/链接）
    AssetPanel.vue      素材库与共用说明影响面
  App.vue             双栏工作区、问题条、基线工具条
scripts/
  engine-smoke.ts     引擎规则冒烟测试
  export-smoke.ts     导出内容冒烟测试（落盘校验）
  cdp-smoke.ts        基于 Chrome DevTools Protocol 的交互冒烟
```

## 设计说明

- 引擎层（`engine.ts`）与 Vue 完全解耦，是纯函数，所有朗读规则与问题判定都能在 Node 下直接测试。
- 「空名称」按 `source === 'empty'` 判定：浏览器对坏图兜底读出的文件名不算有效名称，
  也不参与「说明重复」统计，避免噪音。
- 悬空引用（素材被撤下）一律按加载失败处理，且不再从已删除素材继承共用说明。
- 所有编辑自动持久化到浏览器 localStorage，「恢复内置练习」可一键还原初始数据。
