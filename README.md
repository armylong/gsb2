# gsb2

## 双历法日期转换（课堂演示）

两套虚构历法（山历 / 潮历）共用同一起点，演示"加一个闰月为什么会把后面的日期都推开"。

```bash
npm install
npm run dev    # 开发预览
npm run build  # 类型检查 + 构建
```

- 历法规则与换算引擎：`src/calendar.ts`
- 页面与交互：`src/App.tsx`、`src/components/CalendarColumn.tsx`