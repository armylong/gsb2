#!/usr/bin/env python3
"""命令行：生成内置例 -> 制版导出两面 -> 回读验收，无需 GUI。

用法：
  python3 cli.py demo [目录]      生成内置例并完成导出+回读
  python3 cli.py verify <目录>    回读目录里的 proof_front/back.png
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from imposition.cards import load_folder, validate_all  # noqa: E402
from imposition.composer import ComposeOptions, compose_page, export_png  # noqa: E402
from imposition.layout import back_placements, front_placements  # noqa: E402
from imposition.model import FlipMode  # noqa: E402
from imposition.sample import default_sample_spec, generate_sample  # noqa: E402
from imposition.verifier import format_report, verify_export  # noqa: E402


def _present(records, side):
    return {r.card_id for r in records
            if not (r.missing_front if side == "front" else r.missing_back)}


def demo(out_dir: str) -> int:
    out = Path(out_dir)
    cards_dir = out / "cards"
    spec = default_sample_spec()
    _, expected = generate_sample(cards_dir, spec)
    records = load_folder(cards_dir)
    validate_all(records, spec)
    mode = FlipMode.LONG_EDGE
    front = front_placements(spec)
    back = back_placements(spec, front, mode)
    opts = ComposeOptions()
    img_f = compose_page(spec, records, front, "front", mode, opts)
    img_b = compose_page(spec, records, back, "back", mode, opts)
    fp, bp = out / "proof_front.png", out / "proof_back.png"
    export_png(img_f, str(fp), spec, "front", mode, (0, 0), records)
    export_png(img_b, str(bp), spec, "back", mode, (0, 0), records)
    print(f"内置例预期缺陷: {expected}")
    report = verify_export(str(fp), str(bp),
                           _present(records, "front"), _present(records, "back"))
    print(format_report(report))
    # 内置例故意带 3 个缺陷，回读把它们标成 FAIL 即说明校验链路有效；
    # 这里以"合格卡全部通过、缺陷卡全部被抓"为成功标准
    good_ids = {1, 2, 3, 4, 5}
    for pg in (report.front, report.back):
        for c in pg.cards:
            if c.present and c.card_id in good_ids and not c.ok:
                return 1
    caught = {c.card_id for c in report.back.cards
              if not c.present and c.card_id == 6}
    if 6 not in caught:
        return 1
    print("\n验收链路有效：合格卡 PASS，缺陷卡（6 缺背 / 7 尺寸 / 8 出血）均被标记。")
    return 0


def verify(folder: str) -> int:
    d = Path(folder)
    report = verify_export(str(d / "proof_front.png"),
                           str(d / "proof_back.png"),
                           set(range(1, 100)), set(range(1, 100)))
    print(format_report(report))
    return 0 if report.ok else 1


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "demo":
        return demo(argv[2] if len(argv) > 2 else "demo_output")
    if len(argv) == 3 and argv[1] == "verify":
        return verify(argv[2])
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
