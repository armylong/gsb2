"""draw_audit 验收测试（纯标准库 unittest）。

覆盖任务的全部硬性要求：
1. 约束/记录可排性区分（合法、记录冲突、约束无解）；
2. 指定考官×科目的精确分布与 >= 实测值的累计尾概率；
3. 小规模与“逐个考生区分”的全量枚举逐单元格对拍；
   考官列置换、同容量考官交换、科目名置换后结果精确不变；
4. 极小众尾概率保留精确分数/高精度十进制/log10，绝不报零；
   同一条件多观测精确排序；分布严格归一；
5. 480 人跨类大组在 192MiB 内给出结果（状态规模 + 实测 RSS）。

运行：
    python3 -m unittest discover -s tests -t . -v
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from draw_audit.cli import main as cli_main  # noqa: E402
from draw_audit.engine import (  # noqa: E402
    compute_distribution,
    fraction_decimal,
    fraction_log10,
    audit,
    compare_queries,
    peak_rss_bytes,
)
from draw_audit.enumerate import enumeration_distributions  # noqa: E402
from draw_audit.model import case_from_dict, instance_feasibility, load_case  # noqa: E402
from draw_audit.invariance import permute_case_dict  # noqa: E402

DATA = ROOT / "data"
SMALL = DATA / "small_case.json"
LARGE = DATA / "large_case.json"
BAD_RECORD = DATA / "infeasible_record.json"
BAD_CONSTRAINTS = DATA / "infeasible_constraints.json"


class SmallEnumerationOracleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.case = load_case(SMALL)
        cls.enum_total, cls.enum_dist = enumeration_distributions(cls.case)

    def test_enumeration_count_is_exact(self) -> None:
        # 12 名考生、4 名容量各 3 的考官，资格过滤后恰有 8000 个合法分配。
        self.assertEqual(self.enum_total, 8000)
        self.assertEqual(len(self.case.persons), 12)

    def test_every_cell_matches_distinguished_enumeration(self) -> None:
        """要求 3：所有 12 个考官×科目单元格，DP 分布与逐考生枚举完全相等。"""
        for (i, j), enum_k_counts in self.enum_dist.items():
            dist = compute_distribution(
                self.case,
                self.case.examiner_names[i],
                self.case.subject_names[j],
            )
            self.assertEqual(
                dist.k_counts,
                enum_k_counts,
                msg=(
                    f"单元格 {self.case.examiner_names[i]}/"
                    f"{self.case.subject_names[j]} DP 与枚举不一致"
                ),
            )
            self.assertEqual(dist.total, self.enum_total)

    def test_primary_observed_tail_exact(self) -> None:
        """实测：考官丁把全部 3 名英语考生接到手，P(k>=3)=400/8000=1/20。"""
        result = audit(self.case)
        self.assertEqual(result.status, "feasible")
        self.assertEqual(result.observed_count, 3)
        self.assertEqual(
            result.distribution.k_counts,
            {0: 400, 1: 3600, 2: 3600, 3: 400},
        )
        self.assertEqual(result.tail_probability, Fraction(1, 20))
        self.assertEqual(result.tail_count, 400)
        self.assertTrue(result.full_dp_match)

    def test_distribution_normalizes_exactly(self) -> None:
        dist = compute_distribution(self.case, "考官丁", "英语")
        self.assertEqual(sum(dist.k_counts.values()), dist.total)
        self.assertEqual(
            sum(Fraction(c, dist.total) for c in dist.k_counts.values()), 1
        )
        self.assertEqual(dist.normalization_residual(), 0)

    def test_observed_count_read_from_target_cell_not_query(self) -> None:
        """显式指定其它单元格且不给 m 时，应读实测矩阵该格（乙/数学=0），
        而不是沿用 query（丁/英语=3）。"""
        result = audit(self.case, examiner="考官乙", subject="数学")
        self.assertEqual(result.observed_count, 0)
        self.assertEqual(result.status, "feasible")
        self.assertEqual(result.tail_probability, Fraction(1, 1))
        # 显式 m 覆盖优先。
        result2 = audit(self.case, examiner="考官乙", subject="数学", observed_count=2)
        self.assertEqual(result2.observed_count, 2)


class InvarianceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.case = load_case(SMALL)
        cls.raw = json.loads(SMALL.read_text(encoding="utf-8"))

    def test_examiner_column_permutation_and_subject_rename_are_invariant(self) -> None:
        """要求 3：重排考官列 + 重排并改名科目，换回对应原名后分布逐 k 相等。"""
        # 考官新列顺序：丁(3)、甲(0)、丙(2)、乙(1)；科目新顺序：英语(2)、
        # 语文(0)、数学(1)，并改名为 C/A/B。
        permuted = permute_case_dict(
            self.raw,
            examiner_new_order=[3, 0, 2, 1],
            subject_new_order=[2, 0, 1],
            subject_new_names=["C-英语", "A-语文", "B-数学"],
        )
        new_case = case_from_dict(permuted)

        for i, e_old in enumerate(self.case.examiner_names):
            for j, s_old in enumerate(self.case.subject_names):
                old_dist = compute_distribution(self.case, e_old, s_old)
                new_subject_name = {
                    0: "A-语文",
                    1: "B-数学",
                    2: "C-英语",
                }[j]
                new_dist = compute_distribution(new_case, e_old, new_subject_name)
                self.assertEqual(
                    new_dist.k_counts,
                    old_dist.k_counts,
                    msg=f"置换后 {e_old}/{s_old} 分布改变",
                )
                self.assertEqual(new_dist.total, old_dist.total)

        # 默认查询（丁/英语/3）在新文件中对应 丁/C-英语/3，尾概率仍为 1/20。
        result = audit(new_case, examiner="考官丁", subject="C-英语", observed_count=3)
        self.assertEqual(result.status, "feasible")
        self.assertEqual(result.tail_probability, Fraction(1, 20))

    def test_swap_same_capacity_examiners_by_file_roundtrip(self) -> None:
        """要求 3：交换三个同容量(3)考官中的两列，经临时文件加载后结果一致。"""
        permuted = permute_case_dict(
            self.raw,
            examiner_new_order=[0, 3, 2, 1],  # 交换 乙(1) 与 丁(3) 的列位置
            subject_new_order=[0, 1, 2],
            subject_new_names=["语文", "数学", "英语"],
        )
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "permuted.json"
            path.write_text(json.dumps(permuted, ensure_ascii=False), encoding="utf-8")
            reloaded = load_case(path)

        original = audit(self.case, examiner="考官丁", subject="英语", observed_count=3)
        swapped = audit(reloaded, examiner="考官丁", subject="英语", observed_count=3)
        self.assertEqual(swapped.status, "feasible")
        self.assertEqual(
            swapped.distribution.k_counts, original.distribution.k_counts
        )
        self.assertEqual(swapped.tail_probability, original.tail_probability)

    def test_input_order_strategy_matches_auto(self) -> None:
        """同一案例按文件列顺序（目标仍置后）与启发式顺序结果相同。"""
        d_auto = compute_distribution(self.case, "考官丁", "英语", order="auto")
        d_input = compute_distribution(self.case, "考官丁", "英语", order="input")
        self.assertEqual(d_input.k_counts, d_auto.k_counts)
        self.assertEqual(d_input.total, d_auto.total)


class LargeGroupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.case = load_case(LARGE)
        cls.result = audit(cls.case)

    def test_instance_is_feasible_and_balanced(self) -> None:
        self.assertEqual(self.case.total_people, 480)
        self.assertEqual(self.case.total_capacity, 480)
        feas = instance_feasibility(self.case)
        self.assertTrue(feas.feasible, msg=feas.reason)
        self.assertEqual(feas.max_flow, 480)

    def test_large_rare_tail_golden_exact_value(self) -> None:
        """大组主结论的黄金精确值（算法回归护栏）。"""
        self.assertEqual(self.result.status, "feasible")
        self.assertEqual(self.result.observed_count, 22)
        tail = self.result.tail_probability
        # P(X_沈雪,综合 >= 22) 的约简精确分数（由整数 DP 直接得到）。
        self.assertEqual(
            f"{tail.numerator}/{tail.denominator}",
            "6340704668475954178751881456/"
            "81639725000797168252348605000790643",
        )
        self.assertGreater(self.result.tail_count, 0)
        self.assertTrue(self.result.full_dp_match)
        # 高精度十进制与 log10 量级正确，且绝不等于 0。
        dec = fraction_decimal(tail, 80)
        self.assertNotEqual(dec, "0")
        self.assertGreater(Decimal(dec), Decimal(0))
        self.assertTrue(dec.startswith("0.0000000776669"))
        log10 = fraction_log10(tail, 50)
        self.assertAlmostEqual(float(log10), -7.10976400766, places=8)

    def test_large_distribution_sums_to_one(self) -> None:
        dist = self.result.distribution
        self.assertEqual(sum(dist.k_counts.values()), dist.total)
        self.assertEqual(dist.normalization_residual(), 0)
        # 支撑覆盖 0..30（沈雪容量 35，综合的灵活名额上限 30）。
        self.assertEqual(dist.support[0], 0)
        self.assertEqual(dist.support[-1], 30)

    def test_large_runs_within_192mib_extra_memory(self) -> None:
        dist = compute_distribution(self.case, "沈雪", "综合")
        self.assertLess(dist.peak_states, 200_000)  # 稀疏状态规模护栏
        rss_mib = peak_rss_bytes() / 1048576
        self.assertLess(rss_mib, 192, msg=f"峰值 RSS {rss_mib:.1f} MiB 超过 192MiB")

    def test_precise_comparison_and_nested_tails(self) -> None:
        """要求 4：同条件不同观测精确比较；阈值越大尾概率越小（精确）。"""
        report = compare_queries(
            self.case,
            [
                ("沈雪", "综合", 22),
                ("沈雪", "综合", 20),
                ("沈雪", "综合", 18),
                ("沈雪", "综合", 15),
                ("沈雪", "综合", 30),
            ],
        )
        by_label = {row["label"]: row for row in report["rows"]}
        p22 = Fraction(**by_label["沈雪|综合|>=22"]["tail_exact"])
        p20 = Fraction(**by_label["沈雪|综合|>=20"]["tail_exact"])
        p18 = Fraction(**by_label["沈雪|综合|>=18"]["tail_exact"])
        p15 = Fraction(**by_label["沈雪|综合|>=15"]["tail_exact"])
        p30 = Fraction(**by_label["沈雪|综合|>=30"]["tail_exact"])
        self.assertLess(p30, p22)
        self.assertLess(p22, p20)
        self.assertLess(p20, p18)
        self.assertLess(p18, p15)
        # 排序首项应为最极端的 >=30。
        self.assertEqual(report["ranking_tail_ascending"][0], "沈雪|综合|>=30")
        # 所有尾概率都有正整数计数，精确十进制非零。
        for row in report["rows"]:
            self.assertGreater(row["tail_assignment_count"], 0)
            self.assertNotEqual(row["tail_decimal"], "0")


class PrecisionFloorTests(unittest.TestCase):
    def test_extremely_small_fraction_does_not_become_zero(self) -> None:
        """即使概率小到 float 下溢（< 1e-308），精确工具仍保留非零结果。"""
        tiny = Fraction(1, 10**500)
        self.assertEqual(float(tiny), 0.0)  # 传统浮点读法确实会报 0
        dec = fraction_decimal(tiny, 80)
        self.assertNotEqual(dec, "0")
        self.assertGreater(Decimal(dec), Decimal(0))
        self.assertEqual(fraction_log10(tiny, 40).split(".")[0], "-500")
        # 精确比较仍可区分 10^-500 与 2*10^-500。
        self.assertLess(tiny, Fraction(2, 10**500))


class InfeasibilityClassificationTests(unittest.TestCase):
    def test_record_conflict_is_distinct_from_rare(self) -> None:
        """要求 1：实测记录与约束冲突 -> infeasible_record，而不是“小概率”。"""
        case = load_case(BAD_RECORD)
        result = audit(case)
        self.assertEqual(result.status, "infeasible_record")
        codes = {issue["code"] for issue in result.record_issues}
        self.assertIn("subject_not_allowed", codes)
        self.assertIn("col_sum_mismatch", codes)
        # 被违规的单元格（考官乙/语文）在约束分布中只能是 0。
        dist = result.distribution
        self.assertEqual(dist.k_counts, {0: dist.total})
        self.assertNotIn(1, dist.k_counts)

    def test_constraints_themselves_unsolvable(self) -> None:
        case = load_case(BAD_CONSTRAINTS)
        feas = instance_feasibility(case)
        self.assertFalse(feas.feasible)
        self.assertEqual(feas.max_flow, 4)
        result = audit(case)
        self.assertEqual(result.status, "infeasible_instance")
        self.assertIsNone(result.distribution)

    def test_unknown_name_is_format_error(self) -> None:
        case = load_case(SMALL)
        with self.assertRaises(Exception):
            compute_distribution(case, "不存在的考官", "英语")


class CliSmokeTests(unittest.TestCase):
    def test_audit_cli_writes_report(self) -> None:
        import contextlib
        import io

        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "report.json"
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = cli_main(["audit", str(SMALL), "--out", str(out)])
            self.assertEqual(rc, 0)
            report = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "feasible")
            self.assertEqual(
                report["tail"]["tail_probability_exact"],
                {"numerator": 1, "denominator": 20},
            )

    def test_compare_cli(self) -> None:
        import contextlib
        import io

        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "cmp.json"
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = cli_main(
                    [
                        "compare", str(SMALL),
                        "--query", "考官丁:英语:3",
                        "--query", "考官丁:英语:2",
                        "--out", str(out),
                    ]
                )
            self.assertEqual(rc, 0)
            payload = json.loads(out.read_text(encoding="utf-8"))
            self.assertIn("ranking_tail_ascending", payload)


if __name__ == "__main__":
    unittest.main(verbosity=2)
