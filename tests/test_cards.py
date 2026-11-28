import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image

from imposition.cards import (load_folder, scan_folder, validate_all,
                              validate_record)
from imposition.model import Issue
from imposition.sample import default_sample_spec, generate_sample
from imposition.units import mm_to_px


class TestCardsAndSample(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.spec = default_sample_spec()
        generate_sample(self.dir, self.spec)

    def tearDown(self):
        self.tmp.cleanup()

    def test_sample_pairing_and_numbering(self):
        fronts, backs = scan_folder(self.dir)
        self.assertEqual(len(fronts), 8)
        self.assertEqual(len(backs), 7)  # 卡 6 缺背面
        records = load_folder(self.dir)
        self.assertEqual([r.card_id for r in records], list(range(1, 9)))

    def test_builtin_defects_detected(self):
        records = load_folder(self.dir)
        validate_all(records, self.spec)
        by_id = {r.card_id: r for r in records}
        self.assertEqual(by_id[6].issues, [Issue.MISSING_BACK])
        self.assertIn(Issue.SIZE_MISMATCH, by_id[7].issues)
        self.assertIn(Issue.BLEED_INSUFFICIENT, by_id[8].issues)
        for cid in (1, 2, 3, 4, 5):
            self.assertEqual(by_id[cid].issues, [])

    def test_missing_front_detected(self):
        from imposition.cards import build_records
        recs = build_records({}, {"x": str(next(iter(self.dir.glob("*_back.png"))))})
        issues = validate_record(recs[0], self.spec)
        self.assertIn(Issue.MISSING_FRONT, issues)

    def test_load_renumbers_present_cards_compactly(self):
        # 删掉卡 3 的两面：现存 7 个主干重新紧凑编号 1..7
        for p in self.dir.glob("card_03_*"):
            p.unlink()
        records = load_folder(self.dir)
        self.assertEqual([r.card_id for r in records], [1, 2, 3, 4, 5, 6, 7])

    def test_missing_side_keeps_slot_in_imposition(self):
        # 卡 6 缺背面：背面页槽 6 仍保留为空占位，槽 7、8 位置不挪动
        from imposition.composer import compose_page
        from imposition.layout import back_placements, front_placements
        from imposition.model import FlipMode
        records = load_folder(self.dir)
        validate_all(records, self.spec)
        front = front_placements(self.spec)
        back_full = back_placements(self.spec, front, FlipMode.LONG_EDGE)
        # 完整版面里槽 7/8 的位置，与含缺卡记录制版所用几何完全一致
        img = compose_page(self.spec, records, back_full, "back",
                           FlipMode.LONG_EDGE)
        self.assertEqual(img.size,
                         (mm_to_px(self.spec.page_w, self.spec.dpi),
                          mm_to_px(self.spec.page_h, self.spec.dpi)))
        slot7 = next(p for p in back_full if p.slot == 6)
        # 槽 6 在第 3 行（行号 2）：y = margin + 2 * 纵向步距
        self.assertAlmostEqual(slot7.artwork_box[1],
                               self.spec.margin + 2 * self.spec.slot_pitch_y)
        # 缺卡不影响槽位总数与后续槽位
        self.assertEqual(len(back_full), self.spec.columns * self.spec.rows)
        slot8 = next(p for p in back_full if p.slot == 7)
        self.assertAlmostEqual(slot8.artwork_box[1], slot7.artwork_box[1])

    def test_export_png_carries_dpi(self):
        path = next(self.dir.glob("card_01_front.png"))
        with Image.open(path) as im:
            self.assertEqual(tuple(round(v) for v in im.info["dpi"]),
                             (self.spec.dpi, self.spec.dpi))

    def test_exact_artwork_size_is_valid(self):
        from imposition.model import CardRecord
        aw = mm_to_px(self.spec.artwork_w, self.spec.dpi)
        ah = mm_to_px(self.spec.artwork_h, self.spec.dpi)
        rec = CardRecord(card_id=1,
                         front_path="f", front_size=(aw, ah),
                         back_path="b", back_size=(aw, ah))
        self.assertEqual(validate_record(rec, self.spec), [])


if __name__ == "__main__":
    unittest.main()
