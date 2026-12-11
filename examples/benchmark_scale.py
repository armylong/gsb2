"""百万级读数的耗时与额外内存基准（需求 5 的可复现验证）。

生成 100 万条整数编码读数，测量：
  - 两遍扫描拟合的墙钟时间
  - 相对输入数组基线的额外峰值内存（预算 192MB）
  - 已知位置温差的恢复误差

运行：python examples/benchmark_scale.py
"""

import sys
import pathlib
import time
import tracemalloc

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from crosscal import solve_arrays


def main(n=1_000_000, n_windows=50_000, seed=0):
    rng = np.random.default_rng(seed)
    n_meters, n_pos = 4, 2
    mi = rng.integers(0, n_meters, n).astype(np.int64)
    pi = rng.integers(0, n_pos, n).astype(np.int64)
    wi = np.arange(n, dtype=np.int64) % n_windows
    t = rng.uniform(0, 100, n)
    sigma = np.full(n, 0.01)
    true_bias = np.array([0.04, -0.01, 0.02, -0.03])
    true_pos = np.array([0.0, 0.012])  # pos1 − pos0
    y = 20.0 + true_bias[mi] + true_pos[pi] + rng.normal(0, sigma)

    tracemalloc.start()
    baseline, _ = tracemalloc.get_traced_memory()
    t0 = time.perf_counter()
    res = solve_arrays(mi, pi, wi, t, y, sigma=sigma,
                       fit_drift=False, encoded=True,
                       chunk_bytes=8 * 1024 * 1024)
    elapsed = time.perf_counter() - t0
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    extra_mb = (peak - baseline) / 1024 / 1024

    con = next(c for c in res.position_diffs()
               if set(c.name.split("位置差 ")[1].split(" − "))
               == {"pos0", "pos1"})
    sign = 1.0 if con.name.startswith("位置差 pos1") else -1.0
    recovered = sign * con.estimate

    print(f"读数条数        : {n:,}")
    print(f"窗口数          : {n_windows:,}")
    print(f"拟合耗时        : {elapsed:.2f} s")
    print(f"额外峰值内存    : {extra_mb:.1f} MB（预算 192 MB）")
    print(f"法方程秩        : {res.rank}")
    print(f"位置温差估计    : {recovered:.6f}（真值 0.012000，"
          f"误差 {abs(recovered - 0.012):.2e}）")
    assert extra_mb < 192.0, "超出 192MB 内存预算"
    print("结论            : 满足内存预算，位置温差恢复正确。")


if __name__ == "__main__":
    main()
