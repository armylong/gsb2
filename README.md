# 双面拼版校样页（Python + PySide6 + Pillow）

本地运行的双面小卡拼版打样/校样工具。解决"正面排好了，一翻纸背面文字跑到
隔壁卡"的问题：背面版面按真实翻纸几何做镜像，长边翻、短边翻都能把每张卡的
背面位置和方向对到对应正面，并支持同点翻纸追踪、错位测量与导出回读验收。

## 安装

```bash
python3 -m venv .venv
.venv/bin/pip install Pillow PySide6
```

## 启动图形界面

```bash
.venv/bin/python run.py
```

启动后自动载入内置的 8 张不对称双面例（含 3 个故意缺陷）。左侧分六组：

1. **载入卡片**：选择文件夹，成对 PNG 按 `_front`/`_back`（也兼容 `_f`/`_b`、
   `_正`/`_反`、`正面`/`背面`）后缀匹配，主干相同即为同一张卡。
2. **页面/卡片规格（毫米）**：页宽高、四周留边、裁切间距、成品宽高、出血宽度、
   像素密度；可自动算行列或手动指定。
3. **翻纸方式与整页微调**：沿长边翻 / 沿短边翻；背面 dx/dy 整页微调（毫米）。
4. **显示选项**：实际裁切线（红虚线）、出血框（蓝线）、偏移校对标、卡号/问题
   标记、10mm 比例尺。只影响显示，不影响导出像素。
5. **预览比例**：缩放/适应窗口/100%。预览缩放不改变打样尺寸，导出像素只由
   物理规格 × DPI 决定。
6. **导出与回读验收**：分别导出两面 PNG，或对已导出的页做回读校验。

## 功能与需求对应

| 需求 | 实现 |
| --- | --- |
| 成对正反 PNG 按页尺寸/留边/间距摆版，留出血并显示实际裁切位置 | `layout.front_placements` 自动网格；`composer` 蓝出血框 + 红虚线裁切框 + 裁切外角线 |
| 沿长边/短边翻，背面对到对应正面，可查同点翻面位置 | `layout.mirror_point`/`back_placements`；GUI 单击取点，两面同步标记理论位与含微调实际位 |
| 缺面/尺寸不合/出血不够标到对应卡，空位置不挪乱后续背面 | `cards.validate_record` 逐卡标问题；槽位号即卡号，缺卡画虚线空框，其余槽位几何不变 |
| 偏移校对标、整页微调、量错位、预览不改打样尺寸 | 四角十字圆校对标（背面随微调移动）；两点测量给补偿量并可一键应用；预览只改 View 变换 |
| 分别导出两面 PNG，按页上 DPI 回读裁卡验四角和卡号，内置不对称例 | `composer.export_png` 写 DPI 与拼版元数据；`verifier` 回读裁卡验四角 L 标与条码卡号；`sample.generate_sample` 内置例 |

## 命令行（无 GUI）

```bash
# 生成内置例 -> 制版导出两面 -> 回读验收，产物在 demo_output/
.venv/bin/python cli.py demo demo_output

# 只对已导出的 proof_front.png / proof_back.png 做回读
.venv/bin/python cli.py verify demo_output
```

## 回读验收在查什么

导出的每张 PNG 都写入物理 DPI 和拼版规格（PNG tEXt）。回读时：

1. 校验像素密度与页像素尺寸是否与规格一致；
2. 按页面标明的裁切几何把每张卡裁出（短边翻的背面先转回 180°）；
3. 验四角 L 形角标是否齐全、横式条码解码出的卡号是否与该位置的卡一致；
4. 量四角校对标中心相对页面零位的偏移，给出实测微调量与逐标残差。

内置例的故意缺陷：卡 6 缺背面（背面页空占位）、卡 7 背面宽 4mm（尺寸不合、
图溢出出血框）、卡 8 背面出血每边少 1mm（出血不够，回读 FAIL）。

## 测试

```bash
QT_QPA_PLATFORM=offscreen .venv/bin/python -I -m unittest discover -s tests -v
```

27 个用例覆盖：翻版镜像几何（含竖版纸转轴互换、镜像对合）、卡片匹配与缺陷
识别、两种翻法的导出回读、微调量测量、GUI 离屏冒烟。

## 代码结构

```
imposition/
  units.py          毫米/像素换算
  model.py          PageSpec / Placement / CardRecord / 问题枚举
  layout.py         网格、正反面槽位、翻版镜像与同点映射
  cards.py          成对 PNG 载入与逐卡校验
  sample.py         内置不对称双面例 + 机读标记几何（回读复用）
  composer.py       Pillow 制版渲染与 PNG 导出（DPI + 元数据）
  verifier.py       导出页回读、裁卡、四角/卡号/校对标验收
  graphics_view.py  可点击取点的 QGraphicsView
  ui.py             PySide6 主界面
run.py              GUI 入口
cli.py              命令行 demo / verify
tests/              单元与冒烟测试
```
