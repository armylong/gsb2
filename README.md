# 纸尺读数 · 本地教学页与布局抖动对照

一个本地静态页面：默认只有一块可以拖动的"小纸尺"，点"播放手势回放"时才按需加载手势回放代码。
附一份"重复布局"的对照和一份修正后的实测报告。

## 运行

```bash
npm install            # 只装 playwright-core
npm run serve          # http://127.0.0.1:4960/
```

页面：`index.html`（教学页）、`compare-clean.html` / `compare-churn.html`（对照）、`report.html`（实测报告）。

实测（真实 Chrome，需本机 `/Applications/Google Chrome.app`）：

```bash
npm run bench          # 写 tools/out/bench.json + 对照截图
npm run report         # 由 bench.json 生成 web/report.html
npm run verify         # 一致性/按需加载/对齐断言
```

## 文件

- `web/ruler.js` 共享几何与单位换算（回放、UI、测量都用同一份）
- `web/ui.js` 常驻的拖尺 / 切单位 / 键盘 / 输入，含 `clean` 与 `churn` 两种实现
- `web/measure.js` 读写记录器：把"读触发布局"和"跳过无变化的写"逐条记下来
- `web/replay.js` **按需加载**的手势回放，`web/workload.js` 固定的手势轨道
- `web/compare.js` 两个对照页共用，只按文件名切 `variant`

## 核心结论

- 屏幕宽窄（390–1440px）回放读数逐位相同：轨迹按比例映射，读数由 mm 换算。
- 拖尺、方向键、输入框最终都落在同一刻度：读数是状态，指针/键盘/输入只是改同一个 `mm`。
- 手势期间不读布局：几何在挂载和尺寸变化时量一次，拖动只做算术 + transform。
- 同一状态下 `clean` 与 `churn` 的截图逐字节相同，但 `churn` 拖动 220 帧要做约 235 次布局。
