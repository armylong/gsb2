#!/usr/bin/env python3
"""确定性的模拟图纸模型.

同一套参数在服务端(瓦片渲染/ground truth)与浏览器端(定位读数核对)
得到完全一致的结果. 所有几何量都用整数或 "分子/分母" 形式表达,
保证 1 个原图像素精度的核对不依赖浮点舍人.

画布(图纸世界, artwork space): AW x AH = 24000 x 16000 像素.
内容:
  * 一组细线折线(印刷规矩线的简化模型);
  * 网格排布的十字定位点, 每个带两位编号;
  * 装饰性文字/色块, 让粗图与细图视觉上可区分.
"""

AW = 24000
AH = 16000

# 定位点网格: 9 列 x 7 行, 间距 2400 x 2000, 四周留边 2400/2000.
MARK_COLS = 9
MARK_ROWS = 7
MARK_DX = 2400
MARK_DY = 2000
MARK_X0 = 2400
MARK_Y0 = 2000

# 十字臂长与细线宽度(图纸像素)
CROSS_ARM = 150
CROSS_W = 26
CROSS_CIRCLE_R = 90


def marks():
    """返回全部定位点: list[(id, x, y)]，坐标均为整数。"""
    out = []
    for r in range(MARK_ROWS):
        for c in range(MARK_COLS):
            mid = r * MARK_COLS + c + 1  # 1..63
            x = MARK_X0 + c * MARK_DX
            y = MARK_Y0 + r * MARK_DY
            out.append((mid, x, y))
    return out


def mark_by_id(mid):
    m = marks()
    return m[mid - 1]


# ---- 细线折线(确定性伪随机) ---------------------------------------------

def _rng(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        # xorshift32
        state ^= (state << 13) & 0xFFFFFFFF
        state ^= (state >> 17) & 0xFFFFFFFF
        state ^= (state << 5) & 0xFFFFFFFF
        state &= 0xFFFFFFFF
        return state

    return nxt


def thin_lines():
    """返回若干条折线, 线宽 14~22 图纸像素, 坐标均为整数。"""
    rnd = _rng(20261212)
    lines = []
    # 横向波浪细线 12 条
    for i in range(12):
        ybase = 700 + i * 1300
        pts = []
        x = 400
        while x <= AW - 400:
            y = ybase + (rnd() % 900) - 450
            pts.append((x, y))
            x += 1500 + (rnd() % 900)
        lines.append({"width": 14 + (rnd() % 9), "points": pts})
    # 纵向折线 8 条
    for i in range(8):
        xbase = 900 + i * 3000
        pts = []
        y = 300
        while y <= AH - 300:
            x = xbase + (rnd() % 1100) - 550
            pts.append((x, y))
            y += 1400 + (rnd() % 800)
        lines.append({"width": 14 + (rnd() % 9), "points": pts})
    return lines


# ---- 色块(让不同缩放级别视觉可区分) ------------------------------------

def color_blocks():
    rnd = _rng(777)
    blocks = []
    for _ in range(40):
        w = 300 + rnd() % 1400
        h = 200 + rnd() % 1000
        x = rnd() % (AW - w)
        y = rnd() % (AH - h)
        shade = 150 + rnd() % 80
        blocks.append((x, y, w, h, shade))
    return blocks


# ---- 扫描版本的精确变换 -------------------------------------------------
# 每个扫描版本给出 artwork->native 的整数分数仿射:
#   nx = (a_num*x + b_num*y + e_num) / den
#   ny = (c_num*x + d_num*y + f_num) / den
# native->artwork 为其逆, 同样以整数分数列出, 浏览器直接照抄, 不做浮点求逆.

def versions_meta():
    """三个模拟扫描版本的元数据(ground truth 就写在这里, 前端不允许反推)."""
    # A: 一版打样, 1:1, 正放, 右侧 18% 没扫到
    A = {
        "id": "A",
        "label": "一版打样·正放 1:1",
        "nativeW": 24000,
        "nativeH": 16000,
        "den": 1,
        "fwd": {"a": 1, "b": 0, "c": 0, "d": 1, "e": 0, "f": 0},
        "inv": {"a": 1, "b": 0, "c": 0, "d": 1, "e": 0, "f": 0},
        # 覆盖多边形(artwork 坐标, 闭区间语义由服务端统一处理)
        "coverage": [[0, 0], [19700, 0], [19700, AH], [0, AH]],
        "note": "右侧约18%未扫到",
    }
    # B: 二版打样, 旋转180° + 缩放 49/50, 左侧与上侧各缺一条
    # nx = (49*(AW-x))/50 = (-49x + 49*AW)/50
    # ny = (49*(AH-y))/50
    # 逆: x = AW - 50*nx/49 ; y = AH - 50*ny/49
    den = 50
    B = {
        "id": "B",
        "label": "二版打样·旋转180° 缩放0.98",
        "nativeW": 23520,   # ceil(49*AW/50)
        "nativeH": 15680,
        "den": den,
        "fwd": {
            "a": -49, "b": 0, "e": 49 * AW,
            "c": 0, "d": -49, "f": 49 * AH,
        },
        "inv": {
            # x = (49*AW - 50*nx)/49 -> 以 den2=49 表达
            "a": -50, "b": 0, "e": 49 * AW,
            "c": 0, "d": -50, "f": 49 * AH,
            "den2": 49,
        },
        # B 实际扫到的 artwork 区域: x>=2100, y>=1600 的矩形
        "coverage": [[2100, 1600], [AW, 1600], [AW, AH], [2100, AH]],
        "note": "左侧与上侧未扫到; 初到只有粗图, 细图陆续补到",
    }
    # B2: 同一侧的补扫件(新板, 绝不替换复核中的 B); 水平镜像 + 缩放 49/50
    # nx = 49*(AW-x)/50 ; ny = 49*y/50 + 200
    den = 50
    B2 = {
        "id": "B2",
        "label": "补扫件·水平镜像 缩放0.98(新板,不替旧版)",
        "nativeW": 23520,
        "nativeH": 15880,
        "den": den,
        "fwd": {
            "a": -49, "b": 0, "e": 49 * AW,
            "c": 0, "d": 49, "f": 200 * 50,
        },
        "inv": {
            # x = (49*AW - 50*nx)/49 ; y = (50*ny - 10000)/49
            "a": -50, "b": 0, "e": 49 * AW,
            "c": 0, "d": 50, "f": -10000,
            "den2": 49,
        },
        # 补扫覆盖中间带与右下; 左上角(x<3200 且 y<2600)仍缺, 与 A 形成差异
        "coverage": [[3200, 2600], [AW, 2600], [AW, AH], [3200, AH]],
        "note": "后到的补扫; 初到为粗图, 细图分块迟到",
    }
    return [A, B, B2]


def ground_truth():
    """供核对脚本使用的独立 ground truth。"""
    return {
        "artwork": {"w": AW, "h": AH},
        "marks": [{"id": m, "x": x, "y": y} for (m, x, y) in marks()],
        "versions": versions_meta(),
    }
