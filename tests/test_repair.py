"""修复: 邻域捐赠安全、边缘与相邻双坏点、rejected 点可捐赠。"""

import numpy as np

from badpixel.model import DefectTable, PixelDefect
from badpixel.repair import build_infos, diff_visual, repair_frame


def make_table(points, width=10, height=10):
    table = DefectTable("dummy.mp4", width, height, frame_count=1, fps=25)
    for (x, y), kind, status in points:
        table.add(PixelDefect(x=x, y=y, kind=kind, status=status, total_frames=1))
    return table


def test_basic_repair_uses_neighbors():
    table = make_table([((5, 5), "hot", "confirmed")])
    frame = np.full((10, 10, 3), 100, np.uint8)
    frame[5, 5] = (255, 255, 255)
    fixed, infos = repair_frame(frame, table)
    assert np.all(fixed[5, 5] == 100)
    info = infos[(5, 5)]
    assert len(info.donor_coords) == 8
    assert (5, 5) not in info.donor_coords
    # 非目标位置原样保留
    assert np.array_equal(fixed[0, 0], frame[0, 0])


def test_adjacent_defects_never_donate_each_other():
    table = make_table([((9, 3), "hot", "confirmed"), ((9, 4), "hot", "confirmed")])
    infos = build_infos(table)
    donors_30 = set(infos[(9, 3)].donor_coords)
    donors_31 = set(infos[(9, 4)].donor_coords)
    assert (9, 4) not in donors_30
    assert (9, 3) not in donors_31
    # 右边缘点: 所有捐赠都在图像内, 且不含相邻坏点
    for info in infos.values():
        assert info.edge
        for (x, y) in info.donor_coords:
            assert 0 <= x < 10 and 0 <= y < 10
    # 实际修复值等于安全捐赠的均值, 而不是相邻坏点的极值
    frame = np.full((10, 10, 3), 100, np.uint8)
    frame[3, 9] = 255
    frame[4, 9] = 255
    fixed, _ = repair_frame(frame, table)
    assert np.all(fixed[3, 9] == 100)
    assert np.all(fixed[4, 9] == 100)


def test_expand_ring_when_neighborhood_blocked():
    """3x3 区域几乎全是坏点时, 必须扩环找更远的安全捐赠。"""
    pts = [((5, 5), "hot", "confirmed")]
    for dy in range(-1, 2):
        for dx in range(-1, 2):
            if (dx, dy) != (0, 0):
                pts.append(((5 + dx, 5 + dy), "hot", "candidate"))
    table = make_table(pts)
    infos = build_infos(table)
    info = infos[(5, 5)]
    assert info.expanded and info.ring >= 1
    assert all(c not in table.donor_excluded_coords() for c in info.donor_coords)


def test_corner_defect_expands_safely():
    table = make_table([((0, 0), "hot", "confirmed")])
    infos = build_infos(table)
    donors = set(infos[(0, 0)].donor_coords)
    assert donors == {(1, 0), (0, 1), (1, 1)}
    assert infos[(0, 0)].edge


def test_candidate_points_excluded_from_donors():
    # 未确认候选也要排除, 避免拿一个疑似坏点去修另一个
    table = make_table([((5, 5), "hot", "confirmed"), ((6, 5), "hot", "candidate")])
    infos = build_infos(table)
    assert (6, 5) not in infos[(5, 5)].donor_coords


def test_rejected_point_allowed_as_donor():
    table = make_table([((5, 5), "hot", "confirmed"), ((6, 5), "hot", "rejected")])
    infos = build_infos(table)
    assert (6, 5) in infos[(5, 5)].donor_coords


def test_manual_points_are_repaired():
    table = make_table([((3, 3), "unknown", "manual")])
    frame = np.zeros((10, 10, 3), np.uint8)
    frame[3, 3] = 255
    fixed, _ = repair_frame(frame, table)
    assert np.all(fixed[3, 3] == 0)


def test_rejected_points_left_untouched():
    table = make_table([((3, 3), "hot", "rejected")])
    frame = np.full((10, 10, 3), 50, np.uint8)
    frame[3, 3] = 255
    fixed, _ = repair_frame(frame, table)
    assert np.all(fixed[3, 3] == 255)


def test_diff_visual_only_shows_changed_area():
    before = np.full((8, 8, 3), 100, np.uint8)
    after = before.copy()
    after[4, 4] = 90
    mask = np.zeros((8, 8), np.uint8)
    mask[4, 4] = 1
    vis = diff_visual(before, after, mask)
    # 远离修改点的位置保持中性灰
    assert np.all(vis[0, 0] == 128)
    # 修改点邻域出现非灰颜色
    assert not np.all(vis[4, 4] == 128)


def test_repair_is_deterministic():
    table = make_table([((5, 5), "hot", "confirmed")])
    frame = np.random.RandomState(0).randint(0, 255, (10, 10, 3), np.uint8)
    out1, _ = repair_frame(frame, table)
    out2, _ = repair_frame(frame, table)
    assert np.array_equal(out1, out2)
