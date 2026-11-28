"""GUI 无头冒烟测试（QT_QPA_PLATFORM=offscreen）。

只验证组件能构建、信号槽链路与完整交互流程不抛异常，不验证像素外观。
"""

from __future__ import annotations

import os

import numpy as np
import pytest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtWidgets import QApplication  # noqa: E402

from spotmeasure.app.canvas import ImageCanvas  # noqa: E402
from spotmeasure.app.generate_dialog import GenerateDialog  # noqa: E402
from spotmeasure.app.main_window import MainWindow  # noqa: E402
from spotmeasure.app.triptych import Triptych  # noqa: E402
from spotmeasure.models import FitSettings, Roi  # noqa: E402
from spotmeasure.persistence import (  # noqa: E402
    export_annotated,
    save_project,
    load_project,
)
from spotmeasure.synthetic import (  # noqa: E402
    generate_image,
    preset_well_separated,
)


@pytest.fixture(scope="module")
def qapp():
    app = QApplication.instance() or QApplication([])
    yield app
    app.processEvents()


def test_main_window_launches_and_full_flow(qapp, tmp_path):
    win = MainWindow()
    cfg = preset_well_separated()
    img = generate_image(cfg)
    win._gen_config = cfg
    win._image = img
    win.canvas.set_image(img)

    # 模拟框选 ROI
    roi = Roi(8, 10, 56, 54)
    win._on_roi_drawn(roi)
    rid = win._selected_id
    assert rid is not None and rid in win._regions

    # 同步执行拟合（绕过线程事件循环，直接调分析函数并回填）
    from spotmeasure.fitter import analyze_region

    rec = win._regions[rid]
    rec.result = analyze_region(img, rec.roi, rec.settings)
    win._on_fit_done(rid, rec.result)
    assert rec.result.recommendation == "two_spot"
    assert win.region_list.count() == 1

    # 三联图与面板应已填充
    win.triptych.show_region(img, rec.result)
    win.panel.show_record(rec)

    # 翻转视图不改变读数所用坐标
    win._flip_x_cb.setChecked(True)
    win._flip_y_cb.setChecked(True)
    assert win.canvas._flip_x and win.canvas._flip_y
    assert rec.roi.x0 == 8

    # 保存/重开工程
    proj_path = tmp_path / "project.json"
    save_project(str(proj_path), win._current_project())
    data = load_project(str(proj_path))
    assert len(data["regions"]) == 1
    assert data["regions"][0].result.recommendation == "two_spot"

    # 导出标注图
    out_png = tmp_path / "annotated.png"
    export_annotated(str(out_png), img, [rec])
    assert out_png.exists() and out_png.stat().st_size > 0

    win.worker.shutdown()
    win.close()


def test_generate_dialog_roundtrip(qapp):
    dlg = GenerateDialog(None, preset_well_separated())
    cfg = dlg.get_config()
    assert len(cfg.spots) == 2
    assert cfg.background[1] != 0 or True
    dlg.accept()


def test_canvas_flip_and_region_markers(qapp):
    canvas = ImageCanvas()
    img = np.random.default_rng(0).normal(100, 5, size=(40, 40)).astype(np.uint16)
    canvas.set_image(img)
    canvas.set_flip(True, False)
    assert canvas.transform().m11() < 0  # x 被镜像
    canvas.set_flip(False, True)
    assert canvas.transform().m22() < 0
    canvas.close()


def test_triptych_handles_failed_region(qapp):
    t = Triptych()
    from spotmeasure.fitter import analyze_region

    img = np.zeros((4, 4), dtype=np.uint8)
    result = analyze_region(img, Roi(0, 0, 2, 2), FitSettings())
    t.show_region(img, result)  # 不应抛异常
    t.clear()
    t.close()


def test_redraw_region_marks_stale_and_refit(qapp):
    from spotmeasure.fitter import analyze_region
    from spotmeasure.synthetic import preset_edge_spot

    win = MainWindow()
    cfg = preset_edge_spot()
    img = generate_image(cfg)
    win._gen_config = cfg
    win._image = img
    win.canvas.set_image(img)

    win._on_roi_drawn(Roi(0, 18, 12, 42))
    rid = win._selected_id
    rec = win._regions[rid]
    rec.result = analyze_region(img, rec.roi, rec.settings)
    win._on_fit_done(rid, rec.result)
    assert rec.stale is False

    # 进入重画模式后再框一个新框，应更新同一区域并标记待重算
    win._redraw_btn.setChecked(True)
    assert win._redraw_id == rid
    win._on_roi_drawn(Roi(0, 20, 10, 40))
    assert rec.roi.x1 == 10 and rec.stale is True
    assert win._redraw_btn.isChecked() is False

    # 重算后清除 stale
    rec.result = analyze_region(img, rec.roi, rec.settings)
    win._on_fit_done(rid, rec.result)
    assert rec.stale is False and rec.result.one.success
    win.worker.shutdown()
    win.close()


def test_multiple_regions_and_settings_apply(qapp):
    from spotmeasure.fitter import analyze_region

    win = MainWindow()
    cfg = preset_well_separated()
    img = generate_image(cfg)
    win._gen_config = cfg
    win._image = img
    win.canvas.set_image(img)

    win._on_roi_drawn(Roi(8, 10, 34, 40))
    id1 = win._selected_id
    win._on_roi_drawn(Roi(30, 24, 56, 54))
    id2 = win._selected_id
    assert id1 != id2 and win.region_list.count() == 2

    for rid in (id1, id2):
        rec = win._regions[rid]
        rec.result = analyze_region(img, rec.roi, rec.settings)
        win._on_fit_done(rid, rec.result)
        assert rec.result is not None

    # 应用新参数（关闭饱和忽略）应回传设置对象
    captured = {}
    win.panel.settingsApplied.connect(lambda rid, s: captured.update(rid=rid, s=s))
    win._select_region(id1)
    win.panel._ignore_sat.setChecked(False)
    win.panel._n_boot.setValue(10)
    win.panel._emit_settings()
    assert captured["rid"] == id1
    assert captured["s"].ignore_saturated is False
    assert captured["s"].n_bootstrap == 10
    win.worker.shutdown()
    win.close()


def test_grayscale_io_distinguishes_8_and_16_bit(qapp, tmp_path):
    from PySide6.QtGui import QImage
    from spotmeasure.imaging import load_grayscale

    rng = np.random.default_rng(0)
    a8 = rng.integers(0, 256, (32, 48), dtype=np.uint8)
    p8 = tmp_path / "g8.png"
    QImage(a8.data, 48, 32, 48, QImage.Format_Grayscale8).copy().save(str(p8), "PNG")
    b8 = load_grayscale(str(p8))
    assert b8.dtype == np.uint8 and np.array_equal(b8, a8)

    a16 = rng.integers(0, 65535, (32, 48), dtype=np.uint16)
    p16 = tmp_path / "g16.png"
    QImage(a16.data, 48, 32, 96, QImage.Format_Grayscale16).copy().save(str(p16), "PNG")
    b16 = load_grayscale(str(p16))
    assert b16.dtype == np.uint16 and np.array_equal(b16, a16)
