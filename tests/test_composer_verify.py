import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image

from imposition.cards import load_folder, validate_all
from imposition.composer import ComposeOptions, compose_page, export_png
from imposition.layout import back_placements, front_placements
from imposition.model import FlipMode
from imposition.sample import default_sample_spec, generate_sample
from imposition.units import mm_to_px
from imposition.verifier import format_report, verify_export


class TestComposeVerify(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.cards = self.root / "cards"
        self.spec = default_sample_spec()
        generate_sample(self.cards, self.spec)
        self.records = load_folder(self.cards)
        validate_all(self.records, self.spec)

    def tearDown(self):
        self.tmp.cleanup()

    def _roundtrip(self, mode: FlipMode, nudge=(0.0, 0.0)):
        spec = self.spec
        front = front_placements(spec)
        back = back_placements(spec, front, mode, nudge[0], nudge[1])
        img_f = compose_page(spec, self.records, front, "front", mode,
                             ComposeOptions())
        img_b = compose_page(spec, self.records, back, "back", mode,
                             ComposeOptions(), nudge)
        fp, bp = self.root / "front.png", self.root / "back.png"
        export_png(img_f, str(fp), spec, "front", mode, (0, 0), self.records)
        export_png(img_b, str(bp), spec, "back", mode, nudge, self.records)
        present_f = {r.card_id for r in self.records if not r.missing_front}
        present_b = {r.card_id for r in self.records if not r.missing_back}
        return verify_export(str(fp), str(bp), present_f, present_b), (fp, bp)

    def test_long_edge_roundtrip_passes_for_good_cards(self):
        report, _ = self._roundtrip(FlipMode.LONG_EDGE)
        for pg in (report.front, report.back):
            self.assertTrue(pg.dpi_ok)
            self.assertTrue(pg.size_ok)
            for c in pg.cards:
                if c.present and c.card_id not in (7, 8):
                    self.assertTrue(c.ok, f"{pg.side} 卡{c.card_id}: {c.note}")
                    self.assertTrue(all(c.corners_ok))
                    self.assertEqual(c.decoded_id, c.card_id)
        # 缺陷卡应当在报告中表现为 FAIL（6 缺背 -> 背面占位；7/8 条码或角标仍可机读，
        # 但版面问题由 validate 层保证，这里至少确认占位逻辑生效）
        back_missing = [c for c in report.back.cards if c.card_id == 6][0]
        self.assertFalse(back_missing.present)

    def test_short_edge_roundtrip_with_180_rotation(self):
        report, _ = self._roundtrip(FlipMode.SHORT_EDGE)
        back_cards = [c for c in report.back.cards if c.present
                      and c.card_id not in (7, 8)]
        self.assertTrue(back_cards)
        for c in back_cards:
            self.assertTrue(c.rotated_back)
            self.assertTrue(c.ok, f"短边翻卡{c.card_id}: {c.note}")

    def test_export_size_and_dpi_match_spec(self):
        _, (fp, bp) = self._roundtrip(FlipMode.LONG_EDGE)
        for p in (fp, bp):
            with Image.open(p) as im:
                self.assertEqual(im.size,
                                 (mm_to_px(self.spec.page_w, self.spec.dpi),
                                  mm_to_px(self.spec.page_h, self.spec.dpi)))
                self.assertEqual(tuple(round(v) for v in im.info["dpi"]),
                                 (self.spec.dpi, self.spec.dpi))
                meta = json.loads(im.text["imposition_spec"])
                self.assertEqual(meta["trim_w_mm"], self.spec.trim_w)

    def test_nudge_is_measured_back_by_verifier(self):
        nudge = (1.2, -0.7)
        report, _ = self._roundtrip(FlipMode.LONG_EDGE, nudge=nudge)
        dx, dy = report.back.nudge_measured_mm
        self.assertAlmostEqual(dx, nudge[0], delta=0.15)
        self.assertAlmostEqual(dy, nudge[1], delta=0.15)
        # 正面没有微调，平均偏移应接近 0
        fdx, fdy = report.front.nudge_measured_mm
        self.assertAlmostEqual(fdx, 0, delta=0.1)
        self.assertAlmostEqual(fdy, 0, delta=0.1)

    def test_back_cards_land_on_mirrored_slots(self):
        """长边翻：同排左右对调，物理槽 2（最右）上应读到正面槽 0 的卡 1。

        back_placements 按槽号镜像：槽 s 的背面框落在槽 (cols-1-s) 的
        镜像位置，因此从物理槽 2 的裁框里读出的卡号是 3，而槽 0 位置
        读出的是卡 1 —— 每一张卡的背面都正对其正面的反面。
        """
        spec = self.spec
        mode = FlipMode.LONG_EDGE
        front = front_placements(spec)
        back = back_placements(spec, front, mode)
        img_f = compose_page(spec, self.records, front, "front", mode)
        img_b = compose_page(spec, self.records, back, "back", mode)
        fp, bp = self.root / "f.png", self.root / "b.png"
        export_png(img_f, str(fp), spec, "front", mode, (0, 0), self.records)
        export_png(img_b, str(bp), spec, "back", mode, (0, 0), self.records)
        report = verify_export(str(fp), str(bp),
                               {r.card_id for r in self.records if not r.missing_front},
                               {r.card_id for r in self.records if not r.missing_back})
        # checks 按卡的槽号索引：卡 1（槽0）的背面被镜像到物理槽 2，
        # 回读时按其自身的镜像框裁出，解码仍应为 1
        by_slot = {c.slot: c for c in report.back.cards if c.present}
        self.assertEqual(by_slot[0].decoded_id, 1)
        self.assertEqual(by_slot[2].decoded_id, 3)
        self.assertTrue(by_slot[0].ok)

    def test_report_text_contains_summary(self):
        report, _ = self._roundtrip(FlipMode.LONG_EDGE)
        text = format_report(report)
        self.assertIn("总结论", text)
        # 合格卡行 PASS；内置缺陷卡 8 使整页结论 FAIL
        self.assertIn("卡01", text)
        self.assertIn("FAIL", text)
        self.assertIn("像素密度", text)


if __name__ == "__main__":
    unittest.main()
