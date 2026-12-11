"""命令行：python -m crosscal.cli readings.csv [-o summary.json]"""

from __future__ import annotations

import argparse
import json
import sys

from .io_csv import solve_csv


def _json_safe(obj):
    if isinstance(obj, float):
        return obj if obj == obj else None  # NaN -> null
    if isinstance(obj, dict):
        return {k: _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_json_safe(v) for v in obj]
    if hasattr(obj, "item"):
        return obj.item()
    return obj


def main(argv=None):
    ap = argparse.ArgumentParser(description="交叉测温记录加权最小二乘校准")
    ap.add_argument("csv", help="读数 CSV：meter,position,window,time,value,sigma")
    ap.add_argument("-o", "--output", help="JSON 摘要输出路径，缺省打印到屏幕")
    ap.add_argument("--chunk-mb", type=float, default=16.0,
                    help="分块临时数组目标内存（MB），默认 16")
    ap.add_argument("--rcond", type=float, default=None,
                    help="秩判定相对阈值，缺省机器精度自适应")
    ap.add_argument("--no-drift", action="store_true",
                    help="不建模每台表的线性慢漂（单时刻测段/静态校准）")
    args = ap.parse_args(argv)

    res = solve_csv(args.csv, rcond=args.rcond, fit_drift=not args.no_drift,
                    chunk_bytes=int(args.chunk_mb * 1024 * 1024))
    summary = _json_safe(res.to_summary_dict())
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as fh:
            fh.write(text)
        print(f"已写入 {args.output}（n={res.n_obs}, rank={res.rank}, "
              f"dof={res.dof}）", file=sys.stderr)
    else:
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
