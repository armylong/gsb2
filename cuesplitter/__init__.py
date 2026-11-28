"""本地连续 WAV 切听 / 分轨工具。

模块划分:
    cue       单文件 CUE 解析与校验 (无 GUI 依赖)
    wavio     PCM WAV 读取 / 切片 / 拼接 / 写回
    model     分轨表模型、两种拆法的区间计算
    demo      生成带已知点声和跨边界持续音的演示卷
    verify    拆开后按区间接回原音的无损校验
    player    QAudioSink 拉模式播放 (仅 GUI 使用)
    gui       PySide6 界面

所有采样位置一律用 *帧号* (frame, 即每声道一个采样的整数位置) 表示,
时间尺上的秒数 = 帧号 / 采样率, 保证时间、采样位置、轨内时间同源。
"""

__all__ = ["cue", "wavio", "model", "demo", "verify"]
__version__ = "1.0.0"
