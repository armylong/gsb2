"""把模拟图纸按某个扫描版本的变换光栅化到 native 瓦片。

设计要点:
  * 图纸内容按整数坐标确定性绘制, 任意子区域可独立重绘, 无需保留整张
    24000x16000 位图;
  * 扫描版本只通过整数分数仿射改变采样位置与朝向(正放/旋转180/镜像),
    细图瓦片逐像素反查到图纸坐标, 十字/细线中心与 ground truth 的偏差
    不超过 1 个原图像素;
  * 粗图(低金字塔层)由细图等价内容降采样得到, 只是分辨率低, 几何不错位。
"""
from PIL import Image, ImageDraw, ImageFont

from . import sample_artwork as art

TILE = 256
LEVELS = 8  # 层 0 最细(1:1), 层 7 为总览

# 每层相对 native 的缩小倍数: 层 0 最细(1:1), 层 7 为总览(1:128)
SCALE_OF_LEVEL = [1 << lv for lv in range(LEVELS)]  # 1,2,4,...,128

# 层 0 的瓦片网格尺寸在请求时按版本 nativeW/H 现算

_FONT_CANDIDATES = [
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/Library/Fonts/Arial.ttf",
]
_font_cache = {}


def _font(size):
    if size not in _font_cache:
        f = None
        for p in _FONT_CANDIDATES:
            try:
                f = ImageFont.truetype(p, size)
                break
            except OSError:
                continue
        _font_cache[size] = f or ImageFont.load_default()
    return _font_cache[size]


# ---------- 图纸空间绘制(任意窗口) ----------

def _draw_artwork_region(win_x, win_y, win_w, win_h, scale):
    """绘制图纸窗口 [win_x, win_y, win_w, win_h](图纸像素),
    输出图像尺寸为 round(win_w*scale) x round(win_h*scale)。
    scale<=1 为降采样。"""
    out_w = max(1, round(win_w * scale))
    out_h = max(1, round(win_h * scale))
    img = Image.new("RGB", (out_w, out_h), (245, 242, 235))
    d = ImageDraw.Draw(img)

    def p(x, y):
        return ((x - win_x) * scale, (y - win_y) * scale)

    # 色块
    for (x, y, w, h, shade) in art.color_blocks():
        x0, y0 = p(max(x, win_x), max(y, win_y))
        x1, y1 = p(min(x + w, win_x + win_w), min(y + h, win_y + win_h))
        if x1 > x0 and y1 > y0:
            d.rectangle([x0, y0, x1, y1], fill=(shade, shade, min(255, shade + 12)))

    lw_scale = max(1.0, scale)
    # 细线
    for line in art.thin_lines():
        pts = [p(x, y) for (x, y) in line["points"]]
        d.line(pts, fill=(40, 52, 70), width=max(1, round(line["width"] * scale)))
    # 参考网格(很淡)
    grid = 1000
    gx0 = (win_x // grid) * grid
    gy0 = (win_y // grid) * grid
    gx = gx0
    while gx <= win_x + win_w:
        x0, _ = p(gx, 0)
        d.line([(x0, 0), (x0, out_h)], fill=(225, 222, 214), width=1)
        gx += grid
    gy = gy0
    while gy <= win_y + win_h:
        _, y0 = p(0, gy)
        d.line([(0, y0), (out_w, y0)], fill=(225, 222, 214), width=1)
        gy += grid

    # 定位点: 圆圈 + 十字 + 编号
    label_px = max(9, round(110 * scale))
    font = _font(label_px)
    arm = art.CROSS_ARM
    cw = max(2, round(art.CROSS_W * scale))
    cr = art.CROSS_CIRCLE_R
    for (mid, mx, my) in art.marks():
        if not (win_x - cr * 2 <= mx <= win_x + win_w + cr * 2 and
                win_y - cr * 2 <= my <= win_y + win_h + cr * 2):
            continue
        cx, cy = p(mx, my)
        r = cr * scale
        d.ellipse([cx - r, cy - r, cx + r, cy + r],
                  outline=(176, 46, 46), width=max(1, round(10 * scale)))
        a = arm * scale
        d.line([(cx - a, cy), (cx + a, cy)], fill=(176, 46, 46), width=cw)
        d.line([(cx, cy - a), (cx, cy + a)], fill=(176, 46, 46), width=cw)
        # 编号放在十字右上方
        txt = f"{mid:02d}"
        d.text((cx + r * 0.5, cy - r - label_px * 1.05), txt,
               fill=(30, 30, 30), font=font)

    return img


# ---------- 整数分数仿射 ----------

class Xform:
    """artwork -> native:
       nx = (a*x + b*y + e)/den ; ny = (c*x + d*y + f)/den
    """

    def __init__(self, meta):
        m = meta["fwd"]
        self.a, self.b, self.e = m["a"], m["b"], m["e"]
        self.c, self.d, self.f = m["c"], m["d"], m["f"]
        self.den = meta["den"]

    def native_of_art(self, x, y):
        nx = (self.a * x + self.b * y + self.e) / self.den
        ny = (self.c * x + self.d * y + self.f) / self.den
        return nx, ny

    def art_of_native(self, nx, ny):
        # 通用求逆(仅服务端渲染用; 浏览器使用 manifest 里的精确 inv)
        a, b, c, d = self.a, self.b, self.c, self.d
        det = a * d - b * c
        rx = self.den * nx - self.e
        ry = self.den * ny - self.f
        x = (d * rx - b * ry) / det
        y = (-c * rx + a * ry) / det
        return x, y


def _point_in_polygon(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi) + xi):
            inside = not inside
        j = i
    return inside


def _tile_coverage(tile_art_bbox, coverage_poly):
    """返回 'full' | 'partial' | 'none'。
    覆盖多边形均为轴对齐矩形, 用矩形相交判断; 同时处理"瓦片包住覆盖区"
    (总览层单瓦跨整张扫描面)与"覆盖区包住瓦片"两种情形。"""
    x0, y0, x1, y1 = tile_art_bbox
    xs = [p[0] for p in coverage_poly]
    ys = [p[1] for p in coverage_poly]
    cx0, cx1 = min(xs), max(xs)
    cy0, cy1 = min(ys), max(ys)
    # 不相交
    if x1 < cx0 or x0 > cx1 or y1 < cy0 or y0 > cy1:
        return "none"
    # 瓦片矩形完全落在覆盖矩形内
    if cx0 <= x0 and x1 <= cx1 and cy0 <= y0 and y1 <= cy1:
        return "full"
    return "partial"


def render_tile(version_meta, level, tx, ty):
    """渲染一个 native 瓦片, 返回 PIL.Image 或 None(完全没扫到)。
    部分覆盖的瓦片: 覆盖区绘制内容, 其余填缺扫底色。"""
    s = SCALE_OF_LEVEL[level]  # 该层 1 像素 = s 个 native 像素
    nx0 = tx * TILE * s
    ny0 = ty * TILE * s
    nx1 = min(version_meta["nativeW"], nx0 + TILE * s)
    ny1 = min(version_meta["nativeH"], ny0 + TILE * s)
    if nx0 >= nx1 or ny0 >= ny1:
        return None

    xf = Xform(version_meta)
    # 瓦片四角反查到图纸空间, 得到图纸窗口
    corners = [xf.art_of_native(nx0, ny0), xf.art_of_native(nx1, ny0),
               xf.art_of_native(nx1, ny1), xf.art_of_native(nx0, ny1)]
    ax0 = max(0, min(p[0] for p in corners))
    ay0 = max(0, min(p[1] for p in corners))
    ax1 = min(art.AW, max(p[0] for p in corners))
    ay1 = min(art.AH, max(p[1] for p in corners))
    if ax1 <= ax0 or ay1 <= ay0:
        return None

    cov = _tile_coverage((ax0, ay0, ax1, ay1), version_meta["coverage"])
    if cov == "none":
        return None

    tile_w = (nx1 - nx0 + s - 1) // s
    tile_h = (ny1 - ny0 + s - 1) // s
    # 在图纸空间按窗口以 1/s 比例绘制, 再重映射到 native 朝向。
    art_scale = 1.0 / s
    src = _draw_artwork_region(int(ax0), int(ay0),
                               int(ax1 - ax0) + 1, int(ay1 - ay0) + 1,
                               art_scale)

    # 把每个输出(瓦片)像素反查到 src 像素。为控制开销, 细图层逐像素,
    # 粗图层走小图双线性。
    if level == 0:
        out = Image.new("RGB", (tile_w, tile_h), (236, 232, 224))
        px = out.load()
        spx = src.load()
        sw, sh = src.size
        poly = version_meta["coverage"]
        for j in range(tile_h):
            nny = ny0 + j * s
            for i in range(tile_w):
                nnx = nx0 + i * s
                ax, ay = xf.art_of_native(nnx, nny)
                if not (0 <= ax < art.AW and 0 <= ay < art.AH):
                    continue
                if not _point_in_polygon(ax, ay, poly):
                    continue
                si = int(ax - ax0) * art_scale
                sj = int(ay - ay0) * art_scale
                if 0 <= si < sw and 0 <= sj < sh:
                    px[i, j] = spx[int(si), int(sj)]
    else:
        # 粗层: src 已是降采样图纸, 用反变换逐点(图小, 成本可接受)
        out = Image.new("RGB", (tile_w, tile_h), (236, 232, 224))
        px = out.load()
        spx = src.load()
        sw, sh = src.size
        poly = version_meta["coverage"]
        for j in range(tile_h):
            nny = ny0 + j * s
            for i in range(tile_w):
                nnx = nx0 + i * s
                ax, ay = xf.art_of_native(nnx, nny)
                if not (0 <= ax < art.AW and 0 <= ay < art.AH):
                    continue
                if not _point_in_polygon(ax, ay, poly):
                    continue
                si = int((ax - ax0) * art_scale)
                sj = int((ay - ay0) * art_scale)
                if 0 <= si < sw and 0 <= sj < sh:
                    px[i, j] = spx[si, sj]
    return out
