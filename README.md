# 岩芯箱 · 钻深对照

本地运行的 Vue 3 + TypeScript 单页应用：岩芯箱按**装入顺序**排放，钻孔记录按**深度**查询，
看一眼就能知道某段深度该去哪个箱、哪一格找。无后端，所有更正与标记只存本机浏览器
（`localStorage`），刷新后保留。

## 运行

```bash
npm install
npm run dev        # 开发服务器
npm test           # 领域逻辑单元测试（Vitest）
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 预览生产构建
```

## 五项需求的实现位置

1. **钻深轴与箱格同屏、双向换算**
   - `src/viz/DepthAxis.vue`：按钻孔深度等比绘制的回次泳道，点击色块看深度。
   - `src/viz/BoxRack.vue`：箱格按装入序号编号；`direction: 'rtl'` 的箱第 1 格渲染在最右。
   - `src/components/DetailPanel.vue`：点任一小段显示浅/深端深度与箱号格位。
2. **缺段区分实物与空段，未知位置不臆造**
   - 位置已知的缺段（`CoreRun.gaps`）画斜纹空块；`unknownLoss` 只在回次表头挂
     「有缺失 · 位置未知」警示与泳道左缘警示条，绝不在深度轴上画猜测缺口。
   - 判定逻辑见 `src/domain/geometry.ts` 的 `stateAt` 与 `src/domain/lookup.ts`。
3. **补取芯并存、相接不等于重叠**
   - 同深度的原取芯缺段与补取实物在查找清单中各自成行，都能点回箱号。
   - `strictOverlap` 要求共享非零长度（1e-9 容差），`[0,2]` 与 `[2,4]` 仅 `touching`。
4. **更正前预览受波及标记，未波及的保留**
   - `src/components/CorrectionPanel.vue` + `useStore.previewSegmentDepth/previewBoxDirection`：
     先在数据副本上重算，列出会失效/不确定的标记，确认后才应用。
   - 标记快照包含箱集合、段集合与覆盖长度；方向更正不触碰深度，标记状态不变。
5. **跨箱查找清单与持久化**
   - `src/domain/lookup.ts` 把查询深度切成「实物 / 已知缺段 / 未知缺失 / 无记录」连续行，
     按深度排序，给出按箱汇总、重叠替代样本、找不到实物的段。
   - `src/store/useStore.ts` 监听状态变化写入 `localStorage`，含旧版本快照字段迁移。

## 数据模型

样例数据在 `src/domain/sample.ts`（0–10 m 钻孔，6 个回次、3 个箱），覆盖已知缺段、
未知缺失、补取重叠、右往左箱、跨箱查询全部场景。替换为真实数据时保持
`src/domain/types.ts` 中的结构即可。

## 测试

- `src/domain/domain.test.ts`：13 个单元测试，钉死相接/重叠区分、未知缺失不定位、
  补取并存、跨箱清单、标记失效（含「箱集合不变但段缩短」回归用例）。
- 关键交互另有端到端断言（更正预览 → 应用 → 刷新持久化、方向更正零影响等）。
