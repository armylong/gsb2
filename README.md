# 厂区安全标识 SVG 净化与隔离预览

值班员在安全排查中需要载入本地 `.svg` 矢量标识核对放大与配色。本应用**先净化、再隔离渲染**：任何脚本、事件属性、动画劫持、外来 HTML、危险协议、外部探针、样式穿透和环状引用炸弹，在进入预览通道之前都会被剥离、改写或拦截，并在右侧给出逐项明细。

## 快速开始

```bash
npm install
npm run dev          # http://localhost:5173
npm run build        # 生产构建
npm run typecheck    # TypeScript 严格模式检查
npm test             # Playwright：单元 + 真实浏览器 + 视觉保真 + 隔离层
```

## 核心能力

| 需求 | 实现 |
| --- | --- |
| 自主净化核心，不依赖第三方库 | `src/sanitizer/` 下自研 XML 读取器、白名单、CSS 作用域器、引用图分析器与序列化器，`package.json` 无任何净化类依赖 |
| 完整保留正常安全标识效果 | 路径/几何/渐变/图案/合规滤镜/中文文字/viewBox 全部保留；`tests/fidelity.spec.ts` 做像素级前后对比 |
| ≥30 类恶意输入 | `tests/fixtures/hostile/` 87 个样本，覆盖 34 个已声明风险类别；`tests/unit.spec.ts` 断言每个声明类别都可被触发（防止"声明了却永远不报"） |
| 真实浏览器多挂载方式零执行/零外联/零卡死/零污染 | `tests/e2e.spec.ts` 逐样本走真实 UI，Playwright 探针记录 `__pwned`、alert、fetch/XHR、resource timeline 与页面样式 |
| 同页多标识互不冲突 | id / class / @keyframes / 引用全部加 `uid` 命名空间，`tests/e2e.spec.ts` 并行挂载 4 份标识并统计冲突为 0 |
| 本地预览与风险明细 | 实时预览 + 按动作筛选的风险卡片（类别、严重度、元素、属性、片段、折叠次数） |

## 架构

```
src/sanitizer/       纯 TypeScript 净化流水线（无 DOM 依赖，可在 Node 中测试）
  parser.ts          容错 XML 读取器：属性、CDATA、DOCTYPE、实体全部按原始结构解析
  allowlist.ts       元素/属性/命名空间白名单（正向列表，未知项一律剥离并上报）
  transform.ts       逐节点转换：脚本/嵌入式/动画/导航/href/样式/数值
  css.ts             CSS 解析、选择器作用域化、@规则、url()、关键帧、声明级清洗
  graph.ts           本地 #id 引用图：Tarjan 环检测 + 渲染展开量（引用炸弹）度量
  risks.ts           风险台账（去重、折叠计数、严重度排序）
  sanitize.ts        编排：文档级检查 → 图分析 → 转换 → 单遍序列化
src/runtime/         浏览器侧：隔离挂载（iframe / img-blob）、自检批处理、多标识共存探针
src/ui/              预览界面（样本库、源码编辑、双通道预览、风险明细、批量检测）
public/preview.html  隔离 iframe 宿主：CSP 禁网、二次 scrub、DOM 导入不执行脚本
```

### 净化流程

1. **文档级**：体积/空文件/非 SVG 根/非 SVG 命名空间直接拦截；DOCTYPE、CDATA、处理指令、注释、重复属性、实体混淆、XML 声明逐项上报。
2. **引用图**：只分析文档内部 `#id` 引用；Tarjan 找环（`use`、`mask`、`pattern`、渐变 `xlink:href`、滤镜 `in/in2`），按**渲染展开量**识别指数级 `<use>` 炸弹，命中即断开。
3. **节点转换**：白名单外的元素（`script`、`foreignObject`、`iframe`、`object`、`animate*`、`a`、表单、媒体、未知标签）整棵移除；`on*`、`formaction`、`srcdoc`、`content`、`http-equiv`、`ping` 等属性移除；`href` 只允许 `#id`；`<image>` 只保留 raster data URI。
4. **CSS**：每条规则强制加 `#svgroot-<uid>` 前缀；`position/z-index/inset/behavior/expression/transform-escape` 剥离；`@import`/`@font-face`/`@charset`/`@namespace` 剥离；`url()` 只保留 `#id` 与 raster data；`@keyframes` 名称加 `uid` 命名空间。
5. **序列化**：单遍输出标准 `image/svg+xml`，转义文本/属性/CSS，根节点统一注入 `xmlns`、`id="svgroot-<uid>"` 与 `data-sanitized-svg`。

### 隔离预览（纵深防御）

- **通道 A**：`iframe` + `sandbox` + CSP（`script-src 'self'`、`connect-src 'none'`、`object-src 'none'`、`base-uri 'none'`）；`preview.js` 还会二次 scrub：移除任何 `on*`、非 `#id`/非 raster data 的 `href/src`、脚本节点。
- **通道 B**：净化结果作为 `blob:` URI 塞进 `<img>`，图片文档按规范不执行脚本、不加载外部子资源。
- 仅净化后成功的文档才进入通道；被拦截文件不渲染，只保留风险明细。

## 安全不变量（测试断言）

- 87 个恶意样本 × 真实浏览器：`__pwned` 为空、alert 为空、fetch/XHR 为空、resource timeline 无外部请求、页面样式与布局不变。
- 34 个风险类别全部可由语料触发，没有"声明了却永远不报"的类别。
- 4 份不同来源标识并行挂载，id/class/keyframes 冲突计数为 0。
- 合规样本净化前后像素墨量差 <6%、主色桶重合 >50%，中文文字与渐变完整保留。

## 扩展语料

```bash
npm run fixtures   # 重新生成 tests/fixtures/hostile 与 manifest.json
```

新增样本时在 `scripts/gen-fixtures.mjs` 的 `fixtures` 数组追加一行；若引入新风险类别，同时在 `src/sanitizer/types.ts` 的 `CATEGORY_META` 注册，`tests/unit.spec.ts` 会强制要求它可被触发。
