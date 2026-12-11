#!/usr/bin/env python3
"""可选可视化：读取 adv2d 输出的 field_*.csv / grid.csv 绘制浓度快照。

仅在安装了 matplotlib 时可用；无 matplotlib 时给出明确提示并退出。
用法：python3 verify/plot_fields.py <run_dir> [out_png]
"""
import os
import sys


def main():
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib.colors import Normalize
    except ImportError:
        sys.exit("未安装 matplotlib，跳过绘图（核心验证不依赖图形库）。")

    run_dir = sys.argv[1]
    out_png = sys.argv[2] if len(sys.argv) > 2 else os.path.join(run_dir, "snapshots.png")

    # 读网格尺寸
    nx = ny = None
    with open(os.path.join(run_dir, "grid.csv")) as f:
        first = f.readline()
        for token in first.replace("#", "").split():
            if token.startswith("nx="):
                nx = int(token.split("=")[1])
            if token.startswith("ny="):
                ny = int(token.split("=")[1])

    fields = sorted(x for x in os.listdir(run_dir) if x.startswith("field_"))
    if not fields:
        sys.exit("未找到 field_*.csv")

    fig, axes = plt.subplots(1, len(fields), figsize=(4 * len(fields), 3.4),
                             squeeze=False)
    vmin, vmax = float("inf"), float("-inf")
    panels = []
    for name in fields:
        data = [[0.0] * nx for _ in range(ny)]
        t = 0.0
        with open(os.path.join(run_dir, name)) as f:
            tline = f.readline()
            for token in tline.replace("#", "").split():
                if token.startswith("t="):
                    t = float(token.split("=")[1])
            for line in f:
                i, j, c = line.split(",")
                data[int(j)][int(i)] = float(c)
        panels.append((t, data))
        flat = [v for row in data for v in row]
        vmin = min(vmin, min(flat))
        vmax = max(vmax, max(flat))

    norm = Normalize(vmin=vmin, vmax=vmax)
    for ax, (t, data) in zip(axes[0], panels):
        im = ax.imshow(data, origin="lower", aspect="auto", norm=norm,
                       cmap="viridis")
        ax.set_title(f"t = {t:.3g}")
        ax.set_xlabel("i")
        ax.set_ylabel("j")
    fig.colorbar(im, ax=axes[0].tolist(), shrink=0.85, label="concentration")
    fig.suptitle(os.path.basename(run_dir))
    fig.tight_layout()
    fig.savefig(out_png, dpi=130)
    print("已写出", out_png)


if __name__ == "__main__":
    main()
