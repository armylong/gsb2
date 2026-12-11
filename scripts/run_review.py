"""对 data/ 下三组数据执行复核并打印报告。"""
import json
from pathlib import Path

from tensile_review import load_csv, material_report

DATA = Path(__file__).resolve().parent.parent / "data"


def fmt_fit(fit: dict) -> str:
    mu = "不可识别" if fit["mu"] is None else f"{fit['mu']:.2f} N"
    sig = "不可识别" if fit["sigma"] is None else f"{fit['sigma']:.2f} N"
    flags = ", ".join(k for k, v in fit["identifiable"].items() if v) or "无"
    return f"mu={mu}  sigma={sig}  可识别参数: {flags}"


def main():
    for name in ("exact_only.csv", "mostly_right_censored.csv", "two_instruments.csv"):
        records = load_csv(DATA / name)
        rep = material_report(records)
        print(f"=== {name} ===")
        print("合并估计:", fmt_fit(rep["pooled"]))
        for r in rep["pooled"]["reasons"]:
            print("  !", r)
        for batch, info in rep["batches"].items():
            c = info["counts"]
            print(
                f"  批 {batch}: 共{info['n_records']}条 "
                f"(精确{c['exact']} 区间{c['interval']} 低于下限{c['left']} "
                f"超上限{c['right']} 无观测{c['missing']})"
            )
            if info["left_censor_limits"]:
                print(f"    下限: {info['left_censor_limits']}")
            if info["right_censor_limits"]:
                print(f"    上限: {info['right_censor_limits']}")
            if info["interval_widths"]:
                print(f"    区间宽度: {info['interval_widths']}")
            print("    分批拟合:", fmt_fit(info["fit"]))
            for r in info["fit"]["reasons"]:
                print("      !", r)
        print()


if __name__ == "__main__":
    main()
