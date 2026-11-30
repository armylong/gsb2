# 双语展厅说明牌排版核对台

本地 React + TypeScript 网页：一边编辑两种语言（中文 LTR / 阿拉伯语 RTL）的对应段落，
一边同时预览横屏、竖屏、手机宽度三种牌面，用来一眼发现同一段话在不同屏幕里被折断或溢出。

## 启动

```bash
npm install
npm run dev      # 本地开发（默认 http://localhost:5173）
npm test         # 33 个单元/集成测试
npm run build    # 类型检查 + 生产构建到 dist/
```

## 功能对照

1. **左右两栏 + 三预览**：左侧编辑两种语言的对应段落，右侧同屏显示横屏/竖屏/手机三个预览。
   每个预览有独立的宽/高（牌面高度即内容预算）；字号、标题字号、行高三个预览共用。
2. **文本标记与溢出**：
   - `{{不可断开的短语}}` —— 渲染为 `white-space: nowrap`，任何屏幕都不折行；
   - `<<允许任意位置断开的长词>>` —— 渲染为 `overflow-wrap: anywhere`；
   - `[[fn:脚注id]]` —— 脚注号。
   真实 DOM 测量内容高度，超出面板预算时面板标红并列出溢出段落；点提示或段落上的
   “回到编辑”按钮，直接聚焦对应 textarea 并全选完整编辑文本。
3. **双语核对与脚注重编号**：一种语言可以缺段，问题清单报告缺段、空段、顺序错位和脚注引用问题，
   可一键以中文顺序对齐并补空段。段落以组为单位移动（两种语言同 id 配对，不拆散），
   脚注定义挂在段落上随之移动，脚注号始终按当前文档顺序从 1 重新编号。
4. **全键盘 / 持久化 / 导出**：
   - `Alt+↑/↓` 成组移动、`Alt+Enter` 新增组、`Alt+Backspace` 删除选中组、`Alt+1/2/3` 切换预览焦点；
   - 所有控件为原生表单元素，可纯键盘操作；切换预览尺寸不改变当前选中段落；
   - 草稿（含选中段落与尺寸设置）防抖写入 `localStorage`，刷新后继续；
   - 导出单文件 HTML，数据与三套尺寸设置全部内嵌，同事打开即看到相同排版；另可导出 JSON。
5. **内置小样**：长标题、多段脚注、不可断短语、可断开长词、中文/阿拉伯语不同阅读方向，
   并故意包含一处缺段和一处顺序错位，打开即可验证溢出提示、问题跳转与对齐。

## 目录结构

```
src/
  types.ts                 数据模型与标记正则
  sampleData.ts            内置小样与默认尺寸
  domain/
    markup.ts              标记解析、脚注收集与重新编号（纯函数）
    docOps.ts              段落组成组增删移动、脚注操作（纯函数）
    validation.ts          缺段/错位/脚注核对与一键对齐（纯函数）
    exporter.ts            单文件 HTML / JSON 导出
  hooks/
    useOverflow.ts         牌面溢出测量（纯判定函数 + DOM hook 分层）
    usePersistedDraft.ts   localStorage 草稿持久化
  components/              Editor / LabelPanel / IssuePanel / SettingsBar / TokenText
  App.test.tsx             集成测试（mock 布局测量，覆盖溢出跳转、键盘、持久化等）
```

## 测试策略

jsdom 没有真实排版，`useOverflow` 的 DOM 测量部分在集成测试中被 mock（按面板高度区分预览），
几何判定本身在 `useOverflow.test.ts` 中以纯函数 `computeOverflow` 单测覆盖。
