import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from imposition.layout import (auto_grid, back_placements, front_placements,
                               mirror_point)
from imposition.model import FlipMode, PageSpec


def spec(**kw):
    base = dict(page_w=297, page_h=210, margin=8, gap=4, trim_w=85,
                trim_h=54, bleed=3, columns=3, rows=3, dpi=300)
    base.update(kw)
    return PageSpec(**base)


class TestLayout(unittest.TestCase):
    def test_auto_grid_a4_landscape(self):
        cols, rows = auto_grid(spec())
        # 含出血卡 91x60，步距 95/64；可用 281x194 -> 3 列 3 行
        self.assertEqual((cols, rows), (3, 3))

    def test_front_placement_geometry(self):
        s = spec()
        ps = front_placements(s)
        self.assertEqual(len(ps), 9)
        p0, p1 = ps[0], ps[1]
        self.assertAlmostEqual(p0.artwork_box[0], 8.0)
        self.assertAlmostEqual(p0.trim_box[0], 11.0)
        self.assertAlmostEqual(p1.artwork_box[0] - p0.artwork_box[0],
                               s.artwork_w + s.gap)
        # 行优先：第 4 个槽换到第二行
        self.assertAlmostEqual(ps[3].artwork_box[1], 8 + s.artwork_h + s.gap)
        self.assertEqual([p.slot for p in ps], list(range(9)))

    def test_long_edge_flip_is_horizontal_mirror_landscape(self):
        s = spec()
        p = mirror_point((10, 20), s, FlipMode.LONG_EDGE)
        self.assertAlmostEqual(p[0], 287)
        self.assertAlmostEqual(p[1], 20)

    def test_short_edge_flip_is_vertical_mirror_landscape(self):
        s = spec()
        p = mirror_point((10, 20), s, FlipMode.SHORT_EDGE)
        self.assertAlmostEqual(p[0], 10)
        self.assertAlmostEqual(p[1], 190)

    def test_long_edge_back_placement_mirrors_slot_positions(self):
        s = spec()
        front = front_placements(s)
        back = back_placements(s, front, FlipMode.LONG_EDGE)
        # 同排左右对调：back[0] 的框 = front[0] 框关于竖轴的镜像
        f0, f2 = front[0], front[2]
        b0, b2 = back[0], back[2]
        self.assertAlmostEqual(b0.artwork_box[0], s.page_w - f0.artwork_box[2])
        self.assertAlmostEqual(b0.artwork_box[1], f0.artwork_box[1])
        self.assertAlmostEqual(b2.artwork_box[0], s.page_w - f2.artwork_box[2])
        self.assertFalse(back[0].rotated_back)
        # 同一物理槽位上，背面属于哪张卡：最右槽读到最左卡
        self.assertAlmostEqual(b2.artwork_box[0], f0.artwork_box[0])

    def test_short_edge_back_placement_rotates_180(self):
        s = spec()
        front = front_placements(s)
        back = back_placements(s, front, FlipMode.SHORT_EDGE)
        # 上下镜像：back[0] 的框 = front[0] 框关于横轴的镜像
        f0, f6 = front[0], front[6]
        self.assertAlmostEqual(back[0].artwork_box[1],
                               s.page_h - f0.artwork_box[3])
        self.assertAlmostEqual(back[6].artwork_box[1],
                               s.page_h - f6.artwork_box[3])
        self.assertTrue(all(p.rotated_back for p in back))

    def test_nudge_shifts_back_only(self):
        s = spec()
        front = front_placements(s)
        back = back_placements(s, front, FlipMode.LONG_EDGE, 1.5, -0.8)
        back0 = back_placements(s, front, FlipMode.LONG_EDGE)
        self.assertAlmostEqual(back[0].artwork_box[0] - back0[0].artwork_box[0], 1.5)
        self.assertAlmostEqual(back[0].artwork_box[1] - back0[0].artwork_box[1], -0.8)

    def test_portrait_page_flip_axes_swap(self):
        # 竖版 A4：长边竖直，沿长边翻应变成横轴镜像
        s = spec(page_w=210, page_h=297)
        p = mirror_point((10, 20), s, FlipMode.LONG_EDGE)
        self.assertAlmostEqual(p[0], 10)
        self.assertAlmostEqual(p[1], 277)
        p2 = mirror_point((10, 20), s, FlipMode.SHORT_EDGE)
        self.assertAlmostEqual(p2[0], 200)
        self.assertAlmostEqual(p2[1], 20)

    def test_mirror_is_involution(self):
        s = spec()
        for mode in FlipMode:
            pt = (37.3, 88.1)
            twice = mirror_point(mirror_point(pt, s, mode), s, mode)
            self.assertAlmostEqual(twice[0], pt[0])
            self.assertAlmostEqual(twice[1], pt[1])


if __name__ == "__main__":
    unittest.main()
