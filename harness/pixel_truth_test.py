#!/usr/bin/env python3
"""服务端像素级 ground truth 核对(独立于浏览器)。

验证: 每个版本里每个定位点的十字交点, 渲染到 native 层 0 瓦片后,
红色十字中心像素恰好落在整数分数仿射预测的 native 像素上(<=1px)。
同时验证变换在标记点上给出整数 native 读数, 以及覆盖区判定。

运行: python3 -I harness/pixel_truth_test.py
"""
import os
import sys

# -I 模式下补用户 site-packages(Pillow)
for c in (
    os.path.expanduser(
        f"~/Library/Python/{sys.version_info.major}.{sys.version_info.minor}/lib/python/site-packages"
    ),
):
    if os.path.isdir(c) and c not in sys.path:
        sys.path.append(c)
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402

from server import sample_artwork as art, render  # noqa: E402


def red_mask(img):
    a = np.array(img)
    return (
        (np.abs(a[:, :, 0].astype(int) - 176) < 40)
        & (np.abs(a[:, :, 1].astype(int) - 46) < 40)
        & (np.abs(a[:, :, 2].astype(int) - 46) < 40)
    )


def main():
    failures = []
    checked = 0
    for meta in art.versions_meta():
        xf = render.Xform(meta)
        for mid, ax, ay in art.marks():
            nx, ny = xf.native_of_art(ax, ay)
            # 标记点 native 必须为整数(分数设计的核心承诺)
            if not (nx == int(nx) and ny == int(ny)):
                failures.append(f"{meta['id']} mark{mid} native 非整数 ({nx},{ny})")
                continue
            tx, ty = int(nx // 256), int(ny // 256)
            img = render.render_tile(meta, 0, tx, ty)
            if img is None:
                # 覆盖区外: 必须确实在 coverage 外
                if render._tile_coverage(
                    (ax - 1, ay - 1, ax + 1, ay + 1), meta["coverage"]
                ) != "none":
                    failures.append(f"{meta['id']} mark{mid} 应渲染却得到 None")
                continue
            red = red_mask(img)
            px, py = int(round(nx - tx * 256)), int(round(ny - ty * 256))
            if not (0 <= px < img.width and 0 <= py < img.height):
                continue
            # 预测像素及其 8 邻域内必须出现红色十字交点(容许 1px 光栅偏差)
            window = red[max(0, py - 1): py + 2, max(0, px - 1): px + 2]
            if not window.any():
                failures.append(
                    f"{meta['id']} mark{mid} 预测像素({px},{py})邻域无十字红色"
                )
            else:
                checked += 1
    print(f"像素核对: 验证 {checked} 个 标记×版本 的十字交点")
    if failures:
        print("失败:")
        for f in failures[:20]:
            print(" -", f)
        print(f"共 {len(failures)} 项失败")
        sys.exit(1)
    print("全部十字交点落在预测 native 像素的 1px 邻域内 ✓")


if __name__ == "__main__":
    main()
