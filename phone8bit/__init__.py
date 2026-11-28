"""八位电话音质试音工具。

三种八位量化对照:
  alaw   —— G.711 A 律压扩 (电话网常用)
  ulaw   —— G.711 μ 律压扩
  pcm8   —— 八位等间距 (均匀量化) 对照
"""

__version__ = "1.0.0"

CODEC_IDS = ("alaw", "ulaw", "pcm8")
CODEC_NAMES = {
    "alaw": "A律 G.711",
    "ulaw": "μ律 G.711",
    "pcm8": "8位等间距",
}
TARGET_SAMPLE_RATE = 8000
