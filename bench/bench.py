"""性能基准:5 万条记录 + 3000 条长短混合查询。

目标:建库 + 接收 Python 请求 + 返回结果总用时 <= 30 秒,
     峰值额外内存 <= 192 MB(以 ru_maxrss 增量近似)。

运行: python3 -I bench/bench.py
"""

import random
import resource
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))
from dedup import DedupEngine  # noqa: E402

N_RECORDS = 50_000
N_QUERIES = 3_000
LONG_RATIO = 0.01
LONG_MAX = 32 * 1024

WORDS = ("夜班 白班 交接 锅炉 压力 温度 正常 异常 巡检 完成 设备 运行 停机 "
         "报警 复位 润滑 更换 备件 记录 签字 确认 一号 二号 三号 机组 阀门 "
         "泵房 配电室 仪表 校准 泄漏 处理 待办 跟进 安全 交底 班前会").split()


def make_short(rng):
    return " ".join(rng.choices(WORDS, k=rng.randint(3, 12)))


def make_long(rng):
    parts = []
    n = 0
    target = rng.randint(LONG_MAX // 4, LONG_MAX)
    while n < target:
        s = make_short(rng) + "。"
        parts.append(s)
        n += len(s)
    return "".join(parts)


def mutate(rng, text, edits):
    """随机编辑:增/删/换/相邻换位,返回新文本。"""
    chars = list(text)
    for _ in range(edits):
        if not chars:
            chars.append(rng.choice(WORDS))
            continue
        op = rng.randint(0, 3)
        pos = rng.randrange(len(chars))
        if op == 0:
            chars.insert(pos, rng.choice("甲乙丙丁戊己庚辛正常✅"))
        elif op == 1 and len(chars) > 1:
            del chars[pos]
        elif op == 2:
            chars[pos] = rng.choice("甲乙丙丁戊己庚辛异常🚨")
        elif pos + 1 < len(chars):
            chars[pos], chars[pos + 1] = chars[pos + 1], chars[pos]
    return "".join(chars)


def maxrss_mb():
    # macOS: ru_maxrss 单位为字节;Linux 为 KB
    v = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return v / 1e6 if sys.platform == "darwin" else v / 1e3


def main():
    rng = random.Random(50149)
    print("生成测试数据 ...", flush=True)
    # 查重场景:记录成簇(同一记录的多个微改副本),查询多为库中记录的近重复
    records = []
    n_long = int(N_RECORDS * LONG_RATIO)
    n_long_bases = n_long // 5
    for _ in range(n_long_bases):
        base = make_long(rng)
        for _ in range(5):
            records.append(mutate(rng, base, rng.randint(0, 6)))
    while len(records) < n_long:
        records.append(make_long(rng))
    n_short_bases = (N_RECORDS - n_long) // 4
    for _ in range(n_short_bases):
        base = make_short(rng)
        for _ in range(3):
            records.append(mutate(rng, base, rng.randint(0, 3)))
        records.append(base)
    while len(records) < N_RECORDS:
        records.append(make_short(rng))
    long_texts = records[:n_long]
    records = [(10_000 + i, t) for i, t in enumerate(records)]
    rng.shuffle(records)

    queries = []
    for i in range(N_QUERIES):
        if i < int(N_QUERIES * LONG_RATIO):
            queries.append(mutate(rng, rng.choice(long_texts),
                                  rng.randint(0, 4)))
        elif rng.random() < 0.85:
            queries.append(mutate(rng, records[rng.randrange(len(records))][1],
                                  rng.randint(0, 3)))
        else:
            queries.append(make_short(rng))

    base_rss = maxrss_mb()
    t0 = time.perf_counter()

    eng = DedupEngine()
    version = eng.build(records)
    t1 = time.perf_counter()

    results = eng.query(version, queries)
    t2 = time.perf_counter()

    peak_rss = maxrss_mb()

    # 抽查:结果结构合法、距离非降、并列按编号升序
    assert len(results) == N_QUERIES
    for hits in results:
        assert 1 <= len(hits) <= 5
        keys = [(d, i) for i, d in hits]
        assert keys == sorted(keys), hits

    print(f"记录数            : {N_RECORDS}(长备忘 {n_long} 条,最长 "
          f"{max(len(t) for _, t in records)} 字符)")
    print(f"查询数            : {N_QUERIES}")
    print(f"建库(含打包)    : {t1 - t0:6.2f} s")
    print(f"批量查询(含解析): {t2 - t1:6.2f} s")
    print(f"总用时            : {t2 - t0:6.2f} s  (目标 <= 30 s)")
    print(f"峰值额外内存      : {peak_rss - base_rss:6.1f} MB (目标 <= 192 MB)")
    eng.close()
    ok = (t2 - t0) <= 30 and (peak_rss - base_rss) <= 192
    print("BENCH", "PASSED" if ok else "FAILED")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
