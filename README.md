# 连续 WAV 切听 / 分轨工具

母带交来只有一个长 WAV 和一份 CUE 时, 先用本工具在同一根时间尺上
听清每首歌正式起点前那一小截 (前导/pregap) 该归谁, 再导出分轨文件。
核心逻辑与 PySide6 界面分离, 可无界面自检。

## 安装

```bash
python3 -m venv .venv
.venv/bin/pip install PySide6
```

只依赖标准库 + PySide6 (Qt Multimedia 走系统 FFmpeg 后端, macOS 开箱即用)。

## 启动

```bash
.venv/bin/python -m cuesplitter            # 图形界面
.venv/bin/python -m cuesplitter selftest   # 无界面自检 (78 项)
.venv/bin/python -m cuesplitter demo <目录> # 只生成演示卷
```

界面里也可以点「生成演示卷并载入」一键造数据。

## 五条需求对应到代码

### 1. 读 44.1kHz WAV + 单文件 CUE, 错误带具体位置

- `cuesplitter/cue.py` — 解析保留每条 INDEX 的源码行号;
  时间戳 `MM:SS:FF` 按 75fps 与实际采样率双向换算。
- `validate()` 逐条返回问题: 缺 INDEX 01、顺序回退、帧号越界、
  INDEX 00 晚于 01、前导早于上一轨正式起点、非 00/01 的 INDEX 等,
  每条都带行号和 `TRACK xx / INDEX yy` 位置。双 FILE、相对 PREGAP
  写法在解析期直接报错。
- 浮点 WAV / 压缩 WAV 在 `wavio.py` 打开时明确拒绝。

### 2. 一根时间尺上的三种时间 + 前导状态

- 所有位置内部只用采样帧号, 秒数 = 帧号 / 采样率, 读数同源
  (`model.locate`)。
- 界面读数行同时显示: 全卷时间(+CUE 近似时间戳)、采样帧位置、
  相对该轨 INDEX 01 的轨内时间 (前导里为负)。
- 时间尺 `gui/timeline.py` 用颜色区分 lead / pregap / body,
  从 body 拖进 pregap 时状态切到「◐ 前导状态」, 归属段与输出文件
  实时对上。

### 3. 两种拆法 + 卷首前导单独保存

- `MODE_CURRENT`: 前导跟当前轨开头;
  `MODE_PREV`: 前导跟前一轨末尾 (Red Book 习惯)。
- 卷首 lead (以及 prev 模式下第一轨自己的前导) 在勾选时单独写成
  `00_lead.wav`, 不勾选则标记丢弃并在界面注明原因。
- 下半部「输出计划」表逐段显示每个源帧区间会写进哪个文件、
  包含哪些段; 分段结构在 `build_plan` 内断言从 0 严丝合缝铺到总帧。

### 4. 交界试听, 切拆法声音不跳; 出口可重新读 WAV 查头尾

- 播放器 `player.py` 用 QAudioSink 拉模式, 播放头只存在自己手里;
  切拆法只重建分段计划, 不调用 seek, 所以正在播的原始声音不跳时间
  (自检与 GUI 冒烟均有断言)。
- 「交界试听」以选中边界为中心开固定秒数窗口循环播放, 停止后恢复
  试听前位置。
- 导出后 `verify.verify_roundtrip` 重新打开每个输出 WAV, 按声明的
  源帧区间逐段与源字节比对, 并单独核对每个文件的头/尾采样。

### 5. 演示卷 + 接回无损校验

- `demo.py` 生成 4 分钟 44.1kHz/16bit/立体声 WAV + 配套 CUE +
  JSON manifest: 全程 220Hz 持续音穿过所有边界, 已知帧上打 880Hz
  汉宁窗点声 (含边界精确帧、边界前后 ±1/±300 帧)。
- 验证 (`verify.py`) 做三件事:
  1. 每个输出文件按区间抽字节与源 WAV 同区间比对 (位级相等);
  2. 全部已写区间做集合运算, 证明与计划区间完全相等 —— 无漏读、
     无重读 (含跨文件重叠);
  3. 头/尾贴边采样核对。
- 自检里还会故意篡改一个输出文件, 确认校验能抓到。

## 目录结构

```
cuesplitter/
  cue.py        CUE 解析/校验 (无 Qt 依赖)
  wavio.py      PCM WAV 帧级读写、播放格式转换
  model.py      原子段/拆法/输出计划/位置归属
  demo.py       演示卷生成
  verify.py     导出 + 字节级接回校验
  player.py     QAudioSink 拉模式播放
  selftest.py   无界面自检
  gui/          PySide6 界面 (timeline 尺子 + main_window)
```

## 设计约束

- 只支持整数 PCM (8/16/24/32-bit), 切片直接拷贝原始字节,
  不重采样、不改增益。
- 区间一律半开 `[start, end)`, 相邻段 `end == 下一段 start`,
  结构上保证不重不漏。
- 越界读取直接抛错而不是静默截断 —— 漏读必须能被测试发现。
