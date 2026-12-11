#!/usr/bin/env python3
"""以子进程方式运行命令并报告峰值 RSS（rusage RUSAGE_CHILDREN）。

用法： python3 -I tools/run_mem.py -- <command> [args...]
输出一行 JSON 到 stdout；子进程的 stderr 原样透传，stdout 透传。
在 macOS 上 ru_maxrss 单位为字节，Linux 上为 KiB，本脚本统一换算 MiB。
"""
import json
import resource
import subprocess
import sys
import time


def main():
    args = sys.argv[1:]
    limit_mib = None
    if args and args[0] == "--limit-mib":
        limit_mib = float(args[1])
        args = args[2:]
    if args and args[0] == "--":
        args = args[1:]
    if not args:
        print("用法: run_mem.py [--limit-mib N] -- <command> [args...]", file=sys.stderr)
        return 2

    start = time.monotonic()
    proc = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True)
    wall = time.monotonic() - start
    ru = resource.getrusage(resource.RUSAGE_CHILDREN)
    raw = ru.ru_maxrss
    if sys.platform == "darwin":
        max_rss_mib = raw / (1024.0 * 1024.0)
        unit = "bytes"
    else:
        max_rss_mib = raw / 1024.0
        unit = "kib"

    sys.stdout.write(proc.stdout)
    if proc.stderr:
        sys.stderr.write(proc.stderr)
    report = {
        "returncode": proc.returncode,
        "wall_seconds": round(wall, 3),
        "ru_maxrss_raw": raw,
        "ru_maxrss_unit": unit,
        "max_rss_mib": round(max_rss_mib, 2),
        "platform": sys.platform,
        "cmd": args,
    }
    print("RUN_MEM_REPORT " + json.dumps(report, ensure_ascii=False))
    if proc.returncode == 0 and limit_mib is not None and max_rss_mib > limit_mib:
        print(f"MEM_BUDGET_FAIL: peak {max_rss_mib:.2f} MiB > limit {limit_mib} MiB",
              file=sys.stderr)
        return 3
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
