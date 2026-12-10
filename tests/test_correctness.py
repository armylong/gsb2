"""正确性测试:与纯 Python 暴力 OSA 实现逐条比对。

运行: python3 -I tests/test_correctness.py
"""

import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))
from dedup import DedupEngine, TOPK  # noqa: E402


def osa(a: str, b: str) -> int:
    """纯 Python OSA 距离(按码位),作为暴力基准。带状 + 倍增,长串也可算。"""
    a, b = list(a), list(b)
    if len(a) > len(b):
        a, b = b, a
    n, m = len(a), len(b)
    band = max(16, m - n)
    while True:
        d = _osa_banded(a, b, band)
        if d <= band:
            return d
        band = min(m, band * 2)
        if band == m:
            return _osa_banded(a, b, m)


def _osa_banded(a, b, band):
    """返回精确距离(若 <= band),否则返回 band + 1。"""
    n, m = len(a), len(b)
    INF = n + m + 1
    if m - n > band:
        return band + 1
    prev2 = None
    prev = [j if j <= band else INF for j in range(m + 1)]
    for i in range(1, n + 1):
        lo = max(1, i - band)
        hi = min(m, i + band)
        cur = [INF] * (m + 1)
        if lo == 1:
            cur[0] = i
        row_min = INF
        for j in range(lo, hi + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            v = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if (i >= 2 and j >= 2 and prev2 is not None
                    and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]):
                v = min(v, prev2[j - 2] + 1)
            cur[j] = v
            if v < row_min:
                row_min = v
        if row_min > band:
            return band + 1
        prev2, prev = prev, cur
    return prev[m] if prev[m] <= band else band + 1


def oracle(records, query):
    """暴力 top-5:(距离, 编号, 序号) 排序,输出 (编号, 距离)。"""
    scored = []
    for seq, (rid, text) in enumerate(records):
        scored.append((osa(query, text), rid, seq))
    scored.sort()
    return [(rid, dist) for dist, rid, _ in scored[:TOPK]]


def check(eng, records, queries, label):
    version = eng.build(records)
    got = eng.query(version, queries)
    for q, g in zip(queries, got):
        want = oracle(records, q)
        assert g == want, f"[{label}] query={q!r}\n got={g}\nwant={want}"
    eng.release(version)
    print(f"ok: {label} ({len(queries)} queries)")


def main():
    rng = random.Random(20261211)
    eng = DedupEngine()

    # 1. 基础编辑:增/删/换/相邻换位
    records = [(1, "abcdef"), (2, "abcdfe"), (3, "abcde"), (4, "zbcdef"),
               (5, "abcdefg"), (6, "xyz")]
    check(eng, records, ["abcdef", "abcdfe", ""], "basic edits & transposition")

    # 2. 空记录与空查询
    records = [(1, ""), (2, ""), (3, "a"), (4, "ab")]
    check(eng, records, ["", "a", "abc"], "empty records")

    # 3. 多语言文字(中日韩、emoji、组合字符、西里尔)
    pool = "夜班交接锅炉压力正常设备巡检完成✅Проверка完了🚨温度"
    records = [(i + 1, "".join(rng.choices(pool, k=rng.randint(0, 30))))
               for i in range(60)]
    queries = ["".join(rng.choices(pool, k=rng.randint(0, 30))) for _ in range(40)]
    check(eng, records, queries, "multilingual")

    # 4. 重复编号与重复内容
    records = [(7, "same text"), (7, "same text"), (3, "same text"),
               (7, "other"), (1, "")]
    check(eng, records, ["same text", "same texu"], "duplicate ids & content")

    # 5. 同距离并列按编号排序
    records = [(9, "abc"), (2, "abd"), (5, "abe"), (1, "abf"),
               (8, "abg"), (3, "abh")]
    got = eng.query(eng.build(records), ["abc"])[0]
    dists = [d for _, d in got]
    ids = [i for i, _ in got]
    assert dists == sorted(dists), got
    assert ids[1:] == sorted(ids[1:]), got  # 并列的第 2 名起按编号升序
    print("ok: tie-break by id")

    # 6. 长备忘(32KB 级)与短记录混合;近距短记录不被长备忘挤掉
    long_base = "".join(rng.choices("交班记录设备正常巡检0123456789", k=32768))
    long_mut = long_base[:100] + "X" + long_base[101:]  # 改 1 字
    records = [(1, long_base), (2, "短记录甲"), (3, "短记录乙"),
               (4, "短记录丙"), (5, "短记录丁"), (6, "短记录戊")]
    queries = [long_mut, "短记录甲!"]
    check(eng, records, queries, "long memo vs short records")

    # 7. 版本化:更新后旧版本结果不变,新版本可见变更
    v1 = eng.build([(1, "alpha"), (2, "beta"), (3, "gamma")])
    before = eng.query(v1, ["alpha", "delta"])
    v2 = eng.update(v1, adds=[(4, "delta"), (5, "alph")], remove_ids=[2])
    after_old = eng.query(v1, ["alpha", "delta"])
    after_new = eng.query(v2, ["alpha", "delta"])
    assert before == after_old, "旧版本结果必须不受更新影响"
    new_ids_delta = [i for i, _ in after_new[1]]
    assert new_ids_delta[0] == 4 and after_new[1][0][1] == 0, after_new
    assert all(i != 2 for i, _ in after_new[0] + after_new[1]), "已删除编号不应出现"
    eng.release(v1)
    eng.release(v2)
    print("ok: versioning & snapshot isolation")

    # 8. 确定性:同一批查询整体跑 vs 切小批跑,结果一致
    records = [(i + 1, "".join(rng.choices(pool, k=rng.randint(5, 40))))
               for i in range(300)]
    queries = ["".join(rng.choices(pool, k=rng.randint(5, 40)))
               for _ in range(120)]
    v = eng.build(records)
    whole = eng.query(v, queries)
    parts = []
    for i in range(0, len(queries), 7):
        parts.extend(eng.query(v, queries[i:i + 7]))
    assert whole == parts, "批次切分不得影响结果"
    again = eng.query(v, queries)
    assert whole == again, "重复查询结果必须一致"
    eng.release(v)
    print("ok: determinism across batch splits & repeats")

    # 9. 随机模糊测试:小库 + 随机查询,逐条对暴力
    for trial in range(5):
        n = rng.randint(1, 80)
        records = [(rng.randint(1, 20),  # 故意制造重复编号
                    "".join(rng.choices(pool + "abc ", k=rng.randint(0, 25))))
                   for _ in range(n)]
        queries = []
        for _ in range(60):
            if records and rng.random() < 0.6:
                base = list(rng.choice(records)[1])
                for _ in range(rng.randint(0, 3)):  # 0~3 次随机编辑
                    if not base:
                        base.append(rng.choice(pool))
                        continue
                    op = rng.randint(0, 3)
                    pos = rng.randrange(len(base))
                    if op == 0:
                        base.insert(pos, rng.choice(pool))
                    elif op == 1 and len(base) > 1:
                        del base[pos]
                    elif op == 2:
                        base[pos] = rng.choice(pool)
                    elif pos + 1 < len(base):
                        base[pos], base[pos + 1] = base[pos + 1], base[pos]
                queries.append("".join(base))
            else:
                queries.append("".join(rng.choices(pool, k=rng.randint(0, 25))))
        check(eng, records, queries, f"fuzz trial {trial}")

    eng.close()
    print("ALL TESTS PASSED")


if __name__ == "__main__":
    main()
