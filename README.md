# gsb2 · 布景视线核对

戏剧课临时布景的视线核对小工具(Vue 3 + TypeScript + Vite, 纯本地)。

## 运行

```bash
npm install
npm run dev   # http://localhost:5173
```

`npm run build` 做类型检查并产出静态文件。

## 判断口径

每块布景视为三维盒子(平面 footprint × 高度 h)。视线是眼睛到目标的线段,
与盒子**相交即挡**——平面恰好擦过边、侧面恰好擦过顶都算挡(闭区间, 保守)。
「最先挡住」= 沿视线方向参数 t 最小的布景, 遮挡点取视线进入其 footprint 处。
平面与侧面共用同一条线段和同一套 t 参数, 所以两个视图的判断永远一致。

## 功能对照

- 平面图摆座位(排数/座距/排距/每排抬升/眼高可调, 单个座位可单独改地面高和眼高)、
  矩形布景(宽/厚/高, 可拖动)、低位/高位两个舞台目标
- 点座位: 平面画出到各目标的视线(实线=被挡, 虚线=可见, 红叉=遮挡点),
  侧面沿选中视线剖开, 标出最先挡住的布景和遮挡点
- 座位组对比: 汇总每个目标的可见情况, 部分可见时列出可见/被挡的座位;
  移动布景只重算视线扫过该板的座位-目标对(面板显示重算/跳过数), 不清空已选座位
- 冻结对比: 冻结布景位置后拖动, 列出「得益/变差」的座位, 点条目跳到对应视线
- 两组预设: 「前后板都可能挡」「只挡前排低位目标」; 可导出带判断口径的 Markdown 座位检查表

## 校验脚本

```bash
npx esbuild scripts/verify-presets.mts --bundle --format=esm --outfile=/tmp/verify-presets.mjs && node /tmp/verify-presets.mjs
npx esbuild scripts/verify-flow.mts --bundle --format=esm --outfile=/tmp/verify-flow.mjs && node /tmp/verify-flow.mjs
```
