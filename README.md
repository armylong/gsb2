# 园林牌匾馆 · 本地版

一组虚构的园林牌匾资料, 用 React + TypeScript + Vite + React Router 做成可分享链接的本地网页。

## 启动

```bash
npm install
npm run dev        # 固定在 http://127.0.0.1:5188 (strictPort, 不会静默换端口)
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 本地预览生产构建
```

## 三种页面与路由

| 页面 | 路由 | 说明 |
| --- | --- | --- |
| 展区 | `/zones/:zoneId` | 长列表, 支持卡片/详列/紧凑三种排版 |
| 单件 | `/plaques/:id` | 单件详情、同展区前后件、私人记号 |
| 对照 | `/compare/:aId/:bId` | 两件并排, 地址固定到这一对组合 |

所有路由都是真实 URL, 复制后在新窗口直接打开即可复现同一内容; 未知路径回首页而不是白屏。

## 需求对应的实现要点

1. **可分享 + 小屏侧栏**
   - 单件与对照组合都有稳定路由; 每页有「复制分享链接」按钮, 首页另列一组可直接粘贴的完整网址。
   - 展示选项(排版)写进 `?view=` query, 随链接分享; 小屏(≤820px)侧栏默认收起为抽屉, 链接指向的主内容不依赖侧栏即可见、可点。

2. **前进/后退恢复选项与列表位置**
   - 列表滚动位置按展区存 `sessionStorage`, 后退回展区时双 rAF 等布局完成后恢复。
   - 同展区「上一件/下一件」用 `replace`, 后退直接回列表来路; 跨展区跳转与对照换件用 `push`, 后退回上一页/上一个组合, 选项随 URL 一并恢复。

3. **私人记号仅本地**
   - 记号存 `localStorage`(`gp.notes.v1`), 只在当前浏览器可见, 列表以小圆点提示; URL 与分享链接不含任何记号字段。

4. **资料移动/撤下两套样例(老链接)**
   - `/plaques/jianshan-old` → 已移到西部展区: 页面说明原状态, 手动按钮去新位置, **不自动跳转、不产生无限重定向**。
   - `/plaques/canglang-retired` → 已撤展: 只显示登记说明, 提供返回原展区入口。
   - 老 id 进对照页时, 在对应槽位内就地说明, 不影响另一槽位。

5. **慢加载与焦点竞争**
   - 「听雨」(`tingyu`)模拟 1.8 秒延迟。`useAsyncResource` 以路由参数为 key, 切换/卸载即置 `cancelled`, 旧请求晚回来只被丢弃, 不能再 `setState` 抢焦点。
   - 首页演示链接覆盖: 正常件、对照组合、慢加载、已移动、已撤下、查无此物、带排版参数的展区。

## 目录结构

```
src/
├── data/          sampleData.ts(虚构资料+老链接登记)  api.ts(带延迟的模拟接口)
├── hooks/         useAsyncResource(竞态安全)  useListScroll  useCopyLink
├── state/         NotesContext(localStorage 记号)  displaySettings(展示选项)
├── routes/        路由表与路径 helper
├── components/    外壳、卡片、记号编辑、分享按钮、状态组件
└── pages/         Home / Zone / Plaque / Compare
```

## 数据说明

全部牌匾、展区、移动与撤展登记均为虚构样例, 集中在 `src/data/sampleData.ts`, 替换成真实数据时保持 `Plaque` / `LegacyEntry` 结构即可。
