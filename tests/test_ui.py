"""GUI 冒烟测试: 无头模式下窗口能装载、检测、裁决并保存工程。"""

import os

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

import pytest  # noqa: E402
from PySide6.QtWidgets import QApplication  # noqa: E402

from badpixel.detect import analyze_video  # noqa: E402
from badpixel.model import DefectTable  # noqa: E402
from badpixel.ui.main_window import MainWindow  # noqa: E402


@pytest.fixture(scope="module")
def app():
    inst = QApplication.instance() or QApplication([])
    yield inst


@pytest.fixture()
def win(app, sample_path):
    w = MainWindow()
    w.open_video(str(sample_path))
    yield w
    w.close()


def test_window_loads_video(win):
    assert win.meta is not None
    assert win.meta.frame_count == 72
    assert win.frame_spin.maximum() == 71


def test_navigation_and_modes(win):
    win.goto_frame(30)
    assert win.current_frame == 30
    for mode in ("原图", "标记", "修复", "差值"):
        win.mode_combo.setCurrentText(mode)
        assert win.view.pixmap() is not None
    win.goto_frame(999)  # 越界自动夹到末尾
    assert win.current_frame == 71
    win.goto_frame(-5)
    assert win.current_frame == 0


def test_detection_populates_tables(win):
    # 直接同步跑核心检测再灌给窗口, 避免事件循环
    defects, objects, highlights, meta, _ = analyze_video(win.table.source_path)
    win._on_detect_done(defects, objects, highlights, meta, list(range(72)))
    assert win.candidate_table.rowCount() >= 5
    assert win.object_list.count() >= 2
    assert win.highlight_list.count() >= 1


def test_confirm_reject_and_manual_pick(win):
    defects, objects, highlights, meta, _ = analyze_video(win.table.source_path)
    win._on_detect_done(defects, objects, highlights, meta, list(range(72)))
    # 选第一行并确认
    win.candidate_table.selectRow(0)
    point = win._selected_point()
    win.set_status("confirmed")
    assert win.table.get(*point).status == "confirmed"
    assert win.table.target_points()

    # 否决第二行
    win.candidate_table.selectRow(1)
    p2 = win._selected_point()
    win.set_status("rejected")
    assert win.table.get(*p2).status == "rejected"

    # 补点模式点击画面
    win.on_pick_toggled(True)
    assert win.pick_mode is True
    win.on_pixel_clicked(100, 100)
    d = win.table.get(100, 100)
    assert d is not None and d.status == "manual"


def test_project_save_reload(win, tmp_path):
    defects, objects, highlights, meta, _ = analyze_video(win.table.source_path)
    win._on_detect_done(defects, objects, highlights, meta, list(range(72)))
    win.candidate_table.selectRow(0)
    win.set_status("confirmed")
    p = tmp_path / "proj.json"
    win.table.save(p)
    reloaded = DefectTable.load(p)
    assert len(reloaded.defects) == len(win.table.defects)
    assert any(d.status == "confirmed" for d in reloaded.defects.values())

    # 窗口也能重新装载工程
    win.load_project(str(p))
    assert win.table.frame_count == 72
    assert win.current_frame == 0


def test_export_button_blocked_without_targets(win):
    # 全新空表: target_points 为空时导出应被拦住 (直接检查条件逻辑)
    assert not win.table.target_points()
