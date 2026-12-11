"""pytest 测试套件。

覆盖:
- M_t 数学性质 (MLE、剖面似然、区间、排列不变、边界);
- 小样端到端: 去重、顺序无关、跨组编号独立、参加但零发现、未参加报错、
  可估计组 N̂ 相对误差 ≤ 1%、下限组行为;
- 置信区间的覆盖率模拟;
- 大样: 300 万行、200 组、峰值内存 ≤ 128 MiB (标记为慢测试)。
"""

from __future__ import annotations

import csv
import json
import os
import random
import resource
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from panel_audit.generate import (  # noqa: E402
    SMALL_SPECS,
    exact_pattern_counts,
    generate_large,
    generate_small,
)
from panel_audit.ingest import audit_records, read_roster  # noqa: E402
from panel_audit.model import (  # noqa: E402
    estimate_group,
    expected_pattern_counts,
    profile_delta,
    profile_loglik,
)
from panel_audit.report import render_json, render_text  # noqa: E402

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# ---------------- 流式分盘与去重的针对性回归 ----------------

class TestSpool:
    def test_cross_chunk_duplicates_removed(self, tmp_path, monkeypatch):
        from panel_audit import ingest

        monkeypatch.setattr(ingest, "CHUNK_EVENTS", 4)  # 强制频繁分块
        sp = ingest._GroupSpool(str(tmp_path), 0)
        events = []
        for _ in range(6):  # 同一批键反复出现, 必然跨块
            for dent, bit in ((1, 1), (1, 2), (2, 1), (3, 4), (4, 8)):
                events.append((dent, bit))
        for dent, bit in events:
            sp.add(dent, bit)
        out = list(sp.iter_sorted_unique())
        assert out == [(1, 1), (1, 2), (2, 1), (3, 4), (4, 8)]

    def test_high_station_bits_no_encoding_collision(self, tmp_path):
        # 10 台检台时最高 bit=512; 历史上的单整数编码 (dent<<8|bit) 会碰撞,
        # 双 uint64 元组键必须无碰撞
        from panel_audit import ingest

        sp = ingest._GroupSpool(str(tmp_path), 0)
        k = 10
        roster = {f"S{j:02d}": 1 << j for j in range(k)}
        # 同一压痕被所有 10 台发现, 再叠加补报
        for _ in range(3):
            for j in range(k):
                sp.add(7, 1 << j)
        sp.add(8, 1)
        out = list(sp.iter_sorted_unique())
        assert len(out) == k + 1
        dents = {}
        for dent, bit in out:
            dents.setdefault(dent, 0)
            dents[dent] |= bit
        assert dents[7] == (1 << k) - 1 and dents[8] == 1

    def test_end_to_end_duplicate_and_interleave(self, tmp_path):
        roster_p = tmp_path / "roster.csv"
        rec_p = tmp_path / "rec.csv"
        with open(roster_p, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["group_id", "station"])
            for st in ("X", "Y", "Z"):
                w.writerow(["g", st])
        with open(rec_p, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["group_id", "station", "dent_id"])
            # dent1: X+Y+Z; dent2: X; dent3: Y+Z; 多条补报, 顺序打乱
            w.writerows(
                [
                    ["g", "Z", 1], ["g", "X", 2], ["g", "Y", 3],
                    ["g", "X", 1], ["g", "Y", 1], ["g", "Z", 3],
                    ["g", "X", 1], ["g", "Y", 3], ["g", "X", 2],
                ]
            )
        roster = read_roster(str(roster_p))
        results, stats = audit_records(str(rec_p), roster)
        r = results[0]
        # 唯一事件: dent1×3 + dent2×1 + dent3×2 = 6; 总行数 9; 补报 3
        assert stats["rows"] == 9 and stats["duplicate_rows"] == 3
        assert r.distinct == 3
        assert r.patterns == {0b111: 1, 0b001: 1, 0b110: 1}
        assert r.marginals == (2, 2, 2)


# ---------------- 模型数学 ----------------

class TestModel:
    def test_k2_near_lincoln_petersen(self):
        # n11=20, n10(Y only)=80, n01(X only)=30; mX=50, mY=100, M=130
        r = estimate_group("t", ("X", "Y"), {0b11: 20, 0b10: 80, 0b01: 30})
        lp = 50 * 100 / 20  # 条件似然 LP = 250; 无条件 MLE 应很接近
        assert r.estimable
        assert abs(r.total_hat - lp) / lp < 0.02
        nbr = [
            profile_loglik(n, 130, [50, 100])
            for n in range(r.total_hat - 2, r.total_hat + 3)
        ]
        assert nbr[2] == max(nbr)  # 邻域内确为最大值

    def test_profile_delta_monotone(self):
        ds = [profile_delta(n, 130, [50, 100]) for n in range(130, 400, 7)]
        assert all(ds[i] > ds[i + 1] for i in range(len(ds) - 1))

    def test_ci_contains_mle_and_respects_floor(self):
        r = estimate_group("t", ("X", "Y"), {0b11: 200, 0b10: 800, 0b01: 300})
        assert r.ci95_low <= r.total_hat <= r.ci95_high
        assert r.ci95_low >= r.distinct
        assert r.unseen_ci95_low == r.ci95_low - r.distinct
        # 区间边界恰好满足 3.841 准则
        for n, inside in ((r.ci95_low, True), (r.ci95_high, True)):
            lr = 2 * (
                profile_loglik(r.total_hat, r.distinct, list(r.marginals))
                - profile_loglik(n, r.distinct, list(r.marginals))
            )
            assert lr <= 3.841458820694124 + 1e-9
        lr_out = 2 * (
            profile_loglik(r.total_hat, r.distinct, list(r.marginals))
            - profile_loglik(r.ci95_high + 1, r.distinct, list(r.marginals))
        )
        assert lr_out > 3.841458820694124

    def test_no_overlap_is_lower_bound(self):
        r = estimate_group("t", ("X", "Y"), {0b10: 80, 0b01: 30})
        assert not r.estimable
        assert r.total_hat is None and r.ci95_low is None
        assert r.lower_bound == 110

    def test_single_station_is_lower_bound(self):
        r = estimate_group("t", ("X",), {0b1: 42})
        assert not r.estimable and r.lower_bound == 42

    def test_empty_group(self):
        r = estimate_group("t", ("X", "Y"), {})
        assert not r.estimable and r.lower_bound == 0
        assert r.marginals == (0, 0)

    def test_silent_station_p_zero(self):
        # X,Y 有重合; Z 参加但零发现
        r = estimate_group(
            "t", ("X", "Y", "Z"), {0b011: 100, 0b001: 40, 0b010: 60}
        )
        assert r.marginals == (140, 160, 0)
        assert r.p_hat[2] == 0.0
        # 与去掉 Z 的两台估计一致
        r2 = estimate_group("t", ("X", "Y"), {0b11: 100, 0b01: 40, 0b10: 60})
        assert r.total_hat == r2.total_hat
        assert r.ci95_low == r2.ci95_low and r.ci95_high == r2.ci95_high

    def test_station_permutation_invariance(self):
        a = {0b001: 10, 0b011: 5, 0b110: 7, 0b100: 3, 0b101: 4}

        def rot(m):  # (A,B,C)->(C,A,B): bit0->bit1, bit1->bit2, bit2->bit0
            return ((m & 1) << 1) | ((m & 2) << 1) | ((m & 4) >> 2)

        b = {rot(m): n for m, n in a.items()}
        r1 = estimate_group("t", ("A", "B", "C"), a)
        r2 = estimate_group("t", ("C", "A", "B"), b)
        assert r1.total_hat == r2.total_hat
        assert r1.ci95_low == r2.ci95_low and r1.ci95_high == r2.ci95_high

    def test_exact_pattern_counts_sum_and_rounding(self):
        probs = (0.8, 0.6, 0.45, 0.25)
        counts = exact_pattern_counts(9000, probs)
        assert sum(counts.values()) == 9000
        expected = expected_pattern_counts(9000, probs)
        for mask, e in expected.items():
            assert abs(counts[mask] - e) < 1.0

    def test_expected_pattern_counts(self):
        e = expected_pattern_counts(1000, (0.5, 0.5))
        assert abs(e[0] - 250) < 1e-9 and abs(e[3] - 250) < 1e-9
        assert abs(sum(e.values()) - 1000) < 1e-9


# ---------------- 小样端到端 ----------------

@pytest.fixture(scope="module")
def small_run(tmp_path_factory):
    out = tmp_path_factory.mktemp("small")
    specs = generate_small(str(out), seed=20261212)
    roster = read_roster(str(out / "roster.csv"))
    results, stats = audit_records(str(out / "records.csv"), roster)
    return out, specs, roster, results, stats


class TestSmallSample:
    def test_roster_membership(self, small_run):
        _, specs, roster, _, _ = small_run
        assert set(roster) == {s.group_id for s in SMALL_SPECS}
        for spec in specs.values():
            assert roster[spec.group_id] == spec.stations

    def test_duplicate_rows_removed(self, small_run):
        _, _, _, results, stats = small_run
        assert stats["duplicate_rows"] > 0
        # 去重后的发现模式计数必须与生成时的精确配数逐模式一致
        # (force_disjoint 组按生成器的再分配规则重建)
        by_id = {r.group_id: r for r in results}
        for spec in SMALL_SPECS:
            r = by_id[spec.group_id]
            counts = exact_pattern_counts(spec.total, spec.probs)
            if spec.force_disjoint:
                k = len(spec.probs)
                rebuilt = {1 << j: 0 for j in range(k)}
                for mask, n in counts.items():
                    if mask == 0:
                        continue
                    if mask & (mask - 1):
                        bits = [j for j in range(k) if mask & (1 << j)]
                        share = n // len(bits)
                        for j in bits:
                            rebuilt[1 << j] += share
                        rebuilt[1 << bits[0]] += n - share * len(bits)
                    else:
                        rebuilt[mask] += n
            else:
                rebuilt = {m: n for m, n in counts.items() if m != 0}
            rebuilt = {m: n for m, n in rebuilt.items() if n > 0}
            assert r.patterns == rebuilt, spec.group_id
            for j in range(len(spec.probs)):
                expected_mj = sum(
                    n for mask, n in rebuilt.items() if mask & (1 << j)
                )
                assert r.marginals[j] == expected_mj

    def test_estimable_groups_within_one_percent(self, small_run):
        _, specs, _, results, _ = small_run
        for r in results:
            truth = specs[r.group_id].total
            if r.estimable:
                rel = abs(r.total_hat - truth) / truth
                assert rel <= 0.01, (r.group_id, r.total_hat, truth, rel)
                assert r.ci95_low <= truth <= r.ci95_high
                assert r.unseen_hat == r.total_hat - r.distinct

    def test_lower_bound_groups(self, small_run):
        _, specs, _, results, _ = small_run
        by_id = {r.group_id: r for r in results}
        for gid in ("G_single", "G_no_overlap", "G_empty"):
            r = by_id[gid]
            assert not r.estimable and r.total_hat is None
            assert r.lower_bound == r.distinct
        # 参加但零发现 vs 没参加: G_empty 两台都在名册且边际为 0
        assert by_id["G_empty"].stations == ("I1", "I2")
        assert by_id["G_empty"].marginals == (0, 0)

    def test_group_local_dent_ids(self, small_run, tmp_path):
        # 不同组使用相同 dent_id 必须各自独立计数: 抽出单组记录独立审计,
        # 结果应与全量审计中的该组完全一致
        out, _, _, results, _ = small_run
        by_id = {r.group_id: r for r in results}
        full_roster = read_roster(str(out / "roster.csv"))
        with open(out / "records.csv", newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            header = next(reader)
            all_rows = list(reader)
        for gid in ("G_wide3", "G_two_sat"):
            sub_roster = {g: st for g, st in full_roster.items() if g == gid}
            sub_rec = tmp_path / f"{gid}.csv"
            with open(sub_rec, "w", newline="", encoding="utf-8") as f:
                w = csv.writer(f)
                w.writerow(header)
                w.writerows(row for row in all_rows if row[0] == gid)
            sub_results, _ = audit_records(str(sub_rec), sub_roster)
            assert sub_results[0].distinct == by_id[gid].distinct
            assert sub_results[0].patterns == by_id[gid].patterns
            assert sub_results[0].total_hat == by_id[gid].total_hat

    def test_record_order_invariance(self, small_run, tmp_path):
        out, _, roster, results, _ = small_run
        with open(out / "records.csv", newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            header = next(reader)
            rows = list(reader)
        rng = random.Random(99)
        rng.shuffle(rows)
        rev = tmp_path / "rev.csv"
        with open(rev, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(header)
            w.writerows(reversed(rows))
        res_rev, stats_rev = audit_records(str(rev), roster)
        rng.shuffle(rows)
        shuf = tmp_path / "shuf.csv"
        with open(shuf, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(header)
            w.writerows(rows)
        res_shuf, stats_shuf = audit_records(str(shuf), roster)
        for a, b, c in zip(results, res_rev, res_shuf):
            assert a.patterns == b.patterns == c.patterns
            assert a.total_hat == b.total_hat == c.total_hat
            assert a.ci95_low == b.ci95_low == c.ci95_low
        assert stats_rev["duplicate_rows"] == stats_shuf["duplicate_rows"]

    def test_unknown_group_and_station_rejected(self, small_run, tmp_path):
        out, _, _, _, _ = small_run
        bad1 = tmp_path / "bad_group.csv"
        bad1.write_text(
            "group_id,station,dent_id\nNOPE,X,1\n", encoding="utf-8"
        )
        roster = read_roster(str(out / "roster.csv"))
        with pytest.raises(ValueError, match="不在名册"):
            audit_records(str(bad1), roster)
        bad2 = tmp_path / "bad_station.csv"
        bad2.write_text(
            "group_id,station,dent_id\nG_single,ZZZ,1\n", encoding="utf-8"
        )
        with pytest.raises(ValueError, match="未参加"):
            audit_records(str(bad2), roster)

    def test_report_renders_and_json_matches(self, small_run):
        _, _, _, results, stats = small_run
        text = render_text(results, stats)
        payload = json.loads(render_json(results, stats))
        assert "整批汇总" in text
        assert payload["batch_summary"]["n_groups"] == len(results)
        est = {r.group_id for r in results if r.estimable}
        assert set(payload["batch_summary"]["estimable_groups"]) == est
        assert set(
            payload["batch_summary"]["lower_bound_only_groups"]
        ) == {r.group_id for r in results if not r.estimable}
        # 可估计组不受其他组缺数据影响: 单独审计 G_silent 结果不变
        # (已在 test_silent_station_p_zero 与本文件其他用例中体现)


# ---------------- 置信区间覆盖率模拟 ----------------

class TestCoverage:
    @pytest.mark.parametrize(
        "total,probs",
        [
            (2000, (0.5, 0.4)),
            (3000, (0.7, 0.3, 0.2)),
            (5000, (0.25, 0.2)),
        ],
    )
    def test_ci_coverage(self, total, probs):
        rng = random.Random(7)
        reps = 300
        covered = 0
        for _ in range(reps):
            patterns: dict[int, int] = {}
            for _ in range(total):
                mask = 0
                for j, p in enumerate(probs):
                    if rng.random() < p:
                        mask |= 1 << j
                if mask:
                    patterns[mask] = patterns.get(mask, 0) + 1
            r = estimate_group("sim", tuple(f"S{j}" for j in range(len(probs))), patterns)
            if r.estimable and r.ci95_low <= total <= r.ci95_high:
                covered += 1
        rate = covered / reps
        # 95% 剖面区间, 300 次重复: 宽松断言避免模拟噪声
        assert 0.90 <= rate <= 0.995, (total, probs, rate)


# ---------------- 大样: 规模与内存 ----------------

class TestLargeSample:
    @pytest.mark.slow
    def test_3m_rows_200_groups_memory(self, tmp_path):
        out = tmp_path / "large"
        t0 = time.perf_counter()
        info = generate_large(str(out), seed=20261212)
        gen_secs = time.perf_counter() - t0
        assert info["n_groups"] == 200
        assert info["rows_written"] >= 2_900_000  # 目标 300 万, 允许小幅波动

        before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        t0 = time.perf_counter()
        roster = read_roster(str(out / "roster.csv"))
        results, stats = audit_records(str(out / "records.csv"), roster)
        audit_secs = time.perf_counter() - t0
        after = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # macOS ru_maxrss 单位为字节
        peak_delta = max(after - before, 0)
        peak_total = after

        assert len(results) == 200
        assert stats["rows"] == info["rows_written"]
        assert stats["duplicate_rows"] == (
            info["rows_written"] - info["unique_rows_written"]
        )

        # 可估计组占绝大多数, 且 N̂ 与真值的中位相对误差很小
        truth = info["truth"]
        rels = []
        ci_hits = 0
        for r in results:
            if r.estimable:
                rels.append(abs(r.total_hat - truth[r.group_id]["N"]) / truth[r.group_id]["N"])
                if r.ci95_low <= truth[r.group_id]["N"] <= r.ci95_high:
                    ci_hits += 1
        assert len(rels) >= 190
        rels.sort()
        assert rels[len(rels) // 2] < 0.01
        assert sum(rels) / len(rels) < 0.02
        assert rels[-1] < 0.01  # 大样本下逐组相对误差都应 < 1%
        assert ci_hits / len(rels) >= 0.90

        print(
            f"\n大样: 生成 {gen_secs:.1f}s, 审计 {audit_secs:.1f}s, "
            f"峰值内存 total={peak_total / 2**20:.1f}MiB "
            f"delta={peak_delta / 2**20:.1f}MiB, "
            f"中位误差 {rels[len(rels)//2]:.4%}, CI 命中 {ci_hits}/{len(rels)}"
        )
        # 任务红线: 从读入到产出报告的进程峰值 ≤ 128 MiB
        # (macOS ru_maxrss 单位为字节; 含解释器基线)
        assert peak_total < 128 * 2**20
