"""规模测试（需求 5）：一百万条记录、极不均批量与权重、
峰值额外内存 ≤128 MiB、读数尺度相差百万倍时方向按独立参考核对。

运行：python -m unittest tests.test_perf -v
（生成约 1M 行 CSV，耗时约几十秒；可用 CABLETEST_SKIP_PERF=1 跳过）
"""

import gc
import os
import random
import sys
import tempfile
import tracemalloc
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from cabletest.collector import Collector
from cabletest.compare import compare
from cabletest.records import read_records

N = 1_000_000
MEM_LIMIT = 128 * 1024 * 1024  # 128 MiB


def _generate(path):
    """生成 1M 条记录：甲厂商以 MV 记录（~0.02），乙厂商以 V 记录（~20000），
    读数尺度相差 1e6；批量极不均（10 个巨批 + 2 万个微批）；权重跨 6 个数量级。
    真实方向：各等级乙的击穿均值略高于甲（乙 = 甲 + 1.5 kV）。
    """
    rng = random.Random(2026)
    # 极不均批量：90% 的试片落在 10 个巨批，其余各自散在一个微批
    n_spec = 200_000  # 20 万试片，每片复测 5 次 -> 100 万条记录
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("vendor,batch,level,specimen,value,censored,weight,unit\n")
        buf = []
        for i in range(N):
            j = i % n_spec  # 试片编号：同一试片的厂商/等级/批次固定
            vendor = "甲" if j % 2 == 0 else "乙"
            level = str(1 + j % 3)
            if j % 10 != 9:
                batch = f"big{j % 10}"
            else:
                batch = f"tiny{j}"
            mean = 20.0 + (1.5 if vendor == "乙" else 0.0)
            t = rng.expovariate(1.0 / mean)
            censored = t >= 30.0
            v = 30.0 if censored else t
            weight = 10 ** rng.uniform(-3, 3)
            specimen = f"sp{j}"
            if vendor == "甲":
                value, unit = v * 1e-3, "MV"  # 读数 ~0.02
            else:
                value, unit = v * 1e3, "V"  # 读数 ~20000
            buf.append(
                f"{vendor},{batch},{level},{specimen},{value:.6f},"
                f"{1 if censored else 0},{weight:.3e},{unit}\n"
            )
            if len(buf) >= 50_000:
                fh.writelines(buf)
                buf.clear()
        if buf:
            fh.writelines(buf)


@unittest.skipIf(os.environ.get("CABLETEST_SKIP_PERF"), "跳过规模测试")
class TestPerf(unittest.TestCase):
    def test_million_records_memory_and_direction(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "records.csv")
            _generate(path)
            self.assertEqual(sum(1 for _ in open(path, encoding="utf-8")) - 1, N)

            gc.collect()
            tracemalloc.start()
            collector = Collector()
            collector.add_all(read_records([path]))  # 记录自带 unit 列，自动换算
            groups = collector.finalize()
            rep = compare(groups, references={"1": 20.0, "2": 20.0, "3": 20.0})
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()

        self.assertLessEqual(
            peak, MEM_LIMIT,
            f"峰值额外内存 {peak / 2**20:.1f} MiB 超过 128 MiB",
        )
        # 方向核对：读数尺度相差 1e6，按独立参考核对必须一致
        self.assertEqual(rep.direction_check, "OK")
        # 每个等级：乙略高于甲，diff 符号与 vendor_a 一致
        self.assertEqual(len(rep.levels), 3)
        for lv in rep.levels:
            self.assertEqual(len(lv.pairs), 1)
            p = lv.pairs[0]
            self.assertEqual(p.diff > 0.0, p.vendor_a == "乙",
                             f"等级 {lv.level} 方向错误: diff={p.diff}")
            self.assertEqual(p.evidence, "sufficient")


if __name__ == "__main__":
    unittest.main()
