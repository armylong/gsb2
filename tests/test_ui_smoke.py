import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtWidgets import QApplication  # noqa: E402

from imposition.model import FlipMode  # noqa: E402
from imposition.ui import MainWindow  # noqa: E402


class TestUISmoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def test_window_opens_with_builtin_sample(self):
        win = MainWindow()
        win.show()
        self.app.processEvents()
        self.assertEqual(len(win.records), 8)
        self.assertIsNotNone(win._front_img)
        self.assertIsNotNone(win._back_img)

    def test_flip_mode_switch_rebuilds(self):
        win = MainWindow()
        win.rad_short.setChecked(True)
        win.rebuild()
        self.assertEqual(win.current_mode(), FlipMode.SHORT_EDGE)
        self.assertTrue(all(p.rotated_back for p in win._placements["back"]))

    def test_zoom_does_not_change_export_pixels(self):
        win = MainWindow()
        before = win._front_img.size
        win._zoom(1.6)
        win._zoom(0.7)
        win.rebuild()
        self.assertEqual(win._front_img.size, before)

    def test_trace_and_measure_workflow(self):
        win = MainWindow()
        win.on_point_clicked("front", 20.0, 30.0)
        self.assertIn("back", win.trace_points)
        # 长边翻：理论镜像 x = 297-20 = 277，微调为 0 时实际=理论
        bx, by = win.trace_points["back"]
        self.assertAlmostEqual(bx, 277.0, places=4)
        self.assertAlmostEqual(by, 30.0, places=4)
        win.measure_misalign()
        self.assertEqual(win._last_measure, (0.0, 0.0))

    def test_nudge_changes_trace_counterpart(self):
        win = MainWindow()
        win.spn_nudge_x.setValue(1.0)
        win.rebuild()
        win.on_point_clicked("front", 20.0, 30.0)
        bx, _ = win.trace_points["back"]
        self.assertAlmostEqual(bx, 278.0, places=4)


if __name__ == "__main__":
    unittest.main()
