# gsb2 · 手势仲裁实验室

移动端展品详情页的手势实验页：纵向滚动详情 + 横滑图片条 + 可缩放插图（编号网格自绘），
用来定位「这次操作到底被哪个区域拿走了」。

## 运行

```bash
npm install
npm run dev      # http://localhost:5173
npm run verify   # 无头重放全部脚本并核对终态
npm run build    # 类型检查 + 构建
```

## 结构

- `src/gesture/engine.ts` — 与框架无关的手势仲裁引擎（纯 TS 状态机）：
  - 三个区域：`zoom`(可缩放插图) / `strip`(横滑图片条) / `page`(纵向页面)
  - 放大后单指拖图；到边继续外拖按溢出方向交接给图片条或页面
  - 普通大小下等位移超阈值后按占优方向一次性锁定（斜向不会两边乱动）
  - 一次连续横划最多走一张；双指缩放锚点保持；松一指重锚定不跳位；pointercancel 清理会话
  - 全程输出调试事件（down / lock / owner / handoff / pinch / cancel / tap / snap …）
- `src/gesture/scripts.ts` — 可重放脚本（区域比例坐标，与布局解耦）+ 终态期望
- `src/App.vue` — 页面与 DOM 接线：真实指针与脚本重放走同一条 PointerEvent 管线
- `src/components/DebugPanel.vue` — 可开关的调试视图（状态 / 归属 / 路径 / 事件流）
- `src/components/ReplayPanel.vue` — 脚本选择、逐步/连续重放、终态核对表
- `scripts/verify.ts` — 无头版重放校验（`npm run verify`）

## 五段脚本

| 脚本 | 覆盖 |
| --- | --- |
| 图边交接 | 放大 4x 后拖到图左缘继续外拖 → 交接图片条 |
| 第二指出入 | 单指→双指缩放→松一指继续拖，锚点不跳位 |
| 取消后恢复 | pointercancel 清理会话，下次从干净状态开始 |
| 斜向锁定 | 斜拖只锁定纵向滚页面，图片条不动 |
| 一划一张 | 长划一次最多走一张，两次划走两张 |

Mac 上用鼠标拖动即单指；双指与取消用右侧面板的脚本重放演示。
