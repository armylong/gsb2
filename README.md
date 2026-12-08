# 表面材质光照试片 · Material Light Coupons

一页用来讲「表面材质在光照下如何表现」的 TypeScript 单页应用：首屏是三张程序生成材质的卡片（小图 + 中文讲解文字，开页即可读）；点击卡片进入全屏 3D 试片后，才能拖动主光源、调整方位/仰角/光强，并回看该材质在基准光源下捕获的固定预览图。

三种表面全部由代码程序化生成，没有任何外部图片、模型或纹理资源：

| 试片 | 材质 | 光照看点 |
| --- | --- | --- |
| 01 高光釉瓷 `glaze` | 象牙釉 + 透明清漆层（低粗糙度 GGX + 清漆 lobe） | 紧实高光点、菲涅耳亮边 |
| 02 拉丝金属 `brush` | 各向异性 GGX + 同向槽纹法线/粗糙度贴图 | 沿拉丝方向拉伸的光带 |
| 03 磨砂微水泥 `matte` | fBm 云斑 + 粗细骨料 + 强凹凸 | 柔和漫反射与颗粒侧光起伏 |

技术栈：**Vite + TypeScript（严格模式）+ 原生 WebGL2 / GLSL ES 3.00**，无运行时框架、无 Three.js，渲染代码完全自控。

## 运行

```bash
npm install        # 仅安装 vite / typescript / playwright-core（测量用）
npm run dev        # 本地开发，默认 http://localhost:5173
npm run build      # tsc --noEmit + vite build，产物在 dist/
npm run preview    # 预览构建产物，固定 http://127.0.0.1:4173
```

## 真实浏览器实测（需求 5 的证据）

```bash
npm run measure
# 等价于：先 npm run build，再用 Playwright 驱动真实 Chromium
# （优先使用本机 Chrome / Playwright 缓存的 Chromium，headless + SwiftShader WebGL2）
```

脚本 `scripts/measure.mjs` 会自动起 `vite preview`、跑完下列场景并写出：

- `reports/measurement.json` —— 全部原始数据（资源时序、逐帧间隔、长任务、计数、断言）
- `reports/measurement.md` —— 人读报告（三段资源/帧开销表、三次进出计数表、竞态与上下文恢复表、断言清单）
- `reports/shots/*.png` —— 首屏、默认/拖拽/固定预览、三次进出、中止恢复、上下文恢复等截图

测量覆盖：

1. **段 A 首屏**：导航/绘制计时、Resource Timing 资源清单、定长 rAF 逐帧间隔与长任务；断言首屏只加载主包与 CSS，**不包含** `swatch-stage` 懒 chunk。
2. **段 B 首次进试片**：懒 chunk 资源与体积、点击到就绪耗时、帧推进、真实鼠标拖拽导致的角度读数与画布像素哈希变化、固定预览 dataURL 校验、模式切回。
3. **段 C 退出后**：返回后循环/会话归零耗时、1s 干净 rAF 帧窗口、`setTimeout(0)` 事件循环 ping、长任务、残留 canvas 计数。
4. **连续三次进出**（glaze → brush → matte）：每轮核对活动绘制循环恰为 1、帧计数推进、退出后归零，以及会话/循环/上下文的创建-销毁计数逐轮平衡（各 +1/−1）。
5. **竞态**：同一任务连点两个试片（只有后选的 brush 接管，glaze 被中止且不建会话）；`open→close→open→close` 突发（零会话残留）；慢初始化检查点期间退出（用 `window.__matlab.debugSlowInit(ms)` 稳定复现）后再进入可正常出帧。
6. **绘制环境恢复**：通过缓存的 `WEBGL_lose_context` 扩展触发 `webglcontextlost/restored`，验证丢失期间 rAF 链不退出、恢复后整体重建 GL 资源且当前试片继续绘制、拖拽仍改变像素。

浏览器可执行文件可用 `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chrome npm run measure` 指定；`SKIP_BUILD=1 node scripts/measure.mjs` 可跳过构建（迭代脚本时用）。

## 架构与关键约束

```
index.html                 静态骨架与全部中文文案（首屏文字不依赖 JS 重绘）
src/main.ts                轻量主包：列表接线、StageController 意图令牌编排、window.__matlab 核验 API
src/data/materials.ts      三种材质的元数据与渲染参数（纯数据，随主包加载，体积极小）
src/ui/thumbnails.ts       列表三张 2D Canvas 固定小图（主包内，非 3D）
src/debug/registry.ts      会话/循环/上下文计数、FrameMeter、生命周期事件、可中止检查点
src/styles.css             浅色讲解页 + 深色舞台 + 响应式
src/stage/                 ← 整个目录只被 main.ts 的 await import('./stage/swatch-stage') 拉入
  swatch-stage.ts          懒加载入口：异步可中止工厂、单 rAF 会话、指针拖光、上下文事件、dispose
  webgl/renderer.ts        WebGL2 资源/五趟绘制/尺寸 DPR/像素哈希/快照/资源释放与上下文重建
  webgl/shaders.ts         材质 PBR-ish 着色器（GGX + 各向异性 + 清漆 + 解析影棚环境 + ACES）
  webgl/textures.ts        三种表面的程序化反照率/法线/粗糙度纹理（CPU 确定性生成）
  webgl/noise.ts           种子随机、值噪声/fBm、高度场转法线
  webgl/geometry.ts       圆角倒角试片、光球、径向辉光精灵、阴影平面、全屏三角
  webgl/math.ts            列主序 mat4 / vec3 工具
scripts/measure.mjs        真实浏览器性能与竞态核验
public/favicon.svg         站点图标
reports/                   实测产物（JSON/MD/截图）
```

**拆包（要求 2）**：生产构建只有三个首屏资源——`index-*.js`（约 20 KB / gzip 8 KB，含列表、缩略图、编排、注册表）、`style-*.css`、`index.html`；全部 WebGL 代码、GLSL、几何与程序化纹理逻辑在独立的 `swatch-stage-*.js`（约 33 KB / gzip 11 KB），首次打开试片时才请求。懒 chunk 通过 `import` 复用主包中的 `registry` 单例，计数不会分裂。

**竞态与生命周期（要求 3、4）**：

- `StageController` 维护单调递增的 `intentSeq` 与每意图一个 `AbortController`；每次 open/close 都使旧意图失效。动态 `import()` 返回后、`createSwatchSession()` 前后、会话挂载前都校验代号与信号；过期结果只做清理，绝不挂载到舞台。
- 工厂在纹理生成与初始化检查点 `await checkpoint(signal)`，中止时已建的 canvas/GL 资源由 catch 与 `dispose()` 完整释放。
- 每个会话拥有**唯一一条** rAF 链（先续帧再渲染，`dispose` 精确 `cancelAnimationFrame`），移除全部监听、断开 `ResizeObserver`、删除 GL 对象、调用缓存的 `WEBGL_lose_context.loseContext()` 并移除 canvas；多次进出后 `activeLoops` 恒为 0/1，不会叠更新。
- `webglcontextlost` 中 `preventDefault` 并跳过 GL 调用但保留循环；`webglcontextrestored` 用保留的 CPU 纹理数据 `buildResources()` 整体重建程序/网格/纹理，当前试片无缝继续。

**核验钩子**：页面暴露 `window.__matlab`（类型见 `src/main.ts` 的 `MatlabApi`），提供 `open/close/getStatus/getFrameStats/readPixelHash/debugLoseContext/debugRestoreContext/debugSlowInit/events`，测量脚本与人工排查都基于它。

## 本地手动验证路径

1. `npm run dev` 打开页面：三张卡片小图与文字立即出现；网络面板首屏无 `swatch-stage` chunk。
2. 点「高光釉瓷」：加载态出现，首次可能停顿（生成纹理/编译着色器）；进入后拖动画面或右侧滑块，光源球与釉面高光跟随；切「固定预览图」看到基准角度静态渲染，切回「实时 3D」状态保留。
3. 快速返回列表：列表文字立即恢复可交互，无持续掉帧；连点不同卡片 / 初始化中按 Esc，最终只显示最后选择的试片。
4. 反复进出三种试片：右下角「运行状态」的活动绘制循环/会话/上下文在进入时为 1、退出后归 0。
