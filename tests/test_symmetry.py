"""标签重命名 / 列顺序调换的数值不变量测试。"""

import tempfile
import unittest

from ceramic_review.verification import label_symmetry_check


class TestLabelSymmetry(unittest.TestCase):
    def test_renaming_colors_and_stations_changes_only_labels(self):
        with tempfile.TemporaryDirectory() as td:
            result = label_symmetry_check(td)
        self.assertTrue(
            result["pass"],
            f"重命名后数值不一致: max_diff={result['max_numeric_diff']}",
        )
        self.assertLess(result["max_numeric_diff"], 1e-9)
        self.assertGreater(result["checks"], 100)
        # 映射确实把中文标签换成了另一套名字
        self.assertTrue(all(v.startswith("Color_") for v in result["color_map"].values()))
        self.assertTrue(all(v.startswith("Station_") for v in result["station_map"].values()))


if __name__ == "__main__":
    unittest.main()
