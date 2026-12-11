#!/usr/bin/env python3
"""
test_big.py — 需求 5 的实测:
  * 用 dmrctl genbig 生成真实的 2 GiB 固定采集档 (约 2700 万条等长帧);
  * read --limit 1 在只读走第一个帧后即返回, 首记录偏移很小、耗时极短;
  * 用 FIFO + 只写入头/首条的慢写者证明: 拿到第一组结果时输入远未读完;
  * /usr/bin/time -l 测全量 scan 的峰值 RSS, 红线 48 MiB;
  * 全量扫描必须 CRC 全过、诊断为 0、记录数与生成量一致量级。

运行: make bigtest   (或 python3 -I tests/test_big.py [size], 默认 2GiB)
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dmr_ref as ref  # noqa: E402

DMRCTL = ref.dmrctl_path()
RSS_LIMIT_BYTES = 48 * 1024 * 1024
SIZE_SPEC = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("DMR_BIG_SIZE", "2GiB")


def parse_size(s):
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([KMG]i?B?)?", s.strip(), re.I)
    if not m:
        raise ValueError(s)
    v = float(m.group(1))
    unit = (m.group(2) or "B").upper()
    mult = {"B": 1, "K": 1000, "KB": 1000, "KIB": 1024,
            "M": 1000 ** 2, "MB": 1000 ** 2, "MIB": 1024 ** 2,
            "G": 1000 ** 3, "GB": 1000 ** 3, "GIB": 1024 ** 3}[unit]
    return int(v * mult)


def run(cmd, timeout=600, **kw):
    return subprocess.run(cmd, capture_output=True, text=True,
                         timeout=timeout, **kw)


def fifo_first_result(d: Path):
    """慢写者只写档案头 + 第一条记录就挂住管道; 读者必须立刻拿到首条。"""
    fifo = d / "stream.fifo"
    os.mkfifo(fifo)
    written = {"n": 0}
    release = threading.Event()

    def writer():
        fd = os.open(fifo, os.O_WRONLY)  # 等读者打开
        try:
            info = {"batch_id": "FIFO-STREAM", "batch_name": "slow writer",
                    "instrument_id": "LR-F", "created_ms": 1}
            head = ref.build_header(info)
            rec = ref.build_record(ref.make_record(0, ref.PRECISIONS[29]))
            os.write(fd, head + rec)
            written["n"] = len(head) + len(rec)
            release.wait(20)  # 保持管道不 EOF
        finally:
            os.close(fd)

    t = threading.Thread(target=writer, daemon=True)
    t.start()
    t0 = time.time()
    try:
        p = run([DMRCTL, "read", str(fifo), "--limit", "1"], timeout=25)
    finally:
        release.set()
        t.join(timeout=3)
    dt = time.time() - t0
    assert p.returncode == 0, f"fifo read rc={p.returncode}\n{p.stderr[-800:]}"
    line = next((ln for ln in p.stdout.splitlines() if ln.strip()), None)
    assert line, "fifo: no first record line"
    obj = json.loads(line)
    assert obj["event"] == "record" and obj["record"]["seq"] == 1
    assert obj["offset"] < 4096, obj["offset"]
    assert written["n"] < 4096, written
    print(f"[big] FIFO 首结果: {dt:.3f}s 返回, 写者当时仅写入 "
          f"{written['n']} 字节, 首帧偏移 {obj['offset']}")
    return dt


def measure_scan_rss(big: Path):
    p = run(["/usr/bin/time", "-l", DMRCTL, "scan", str(big)], timeout=600)
    if p.returncode != 0:
        raise AssertionError(f"scan rc={p.returncode}\n{p.stderr[-2000:]}")
    summary = json.loads(p.stdout.strip().splitlines()[-1])
    m = re.search(r"(\d+)\s+maximum resident set size", p.stderr)
    assert m, f"cannot parse RSS from time output:\n{p.stderr[-1000:]}"
    rss_raw = int(m.group(1))
    rss_bytes = rss_raw if rss_raw > 1_000_000 else rss_raw * 1024
    tm = re.search(r"([\d.]+)\s+real", p.stderr)
    real = float(tm.group(1)) if tm else -1
    return summary, rss_bytes, real, p.stderr


def main():
    target = parse_size(SIZE_SPEC)
    d = Path(tempfile.mkdtemp(prefix="dmr-big-"))
    big = d / f"big-{SIZE_SPEC.replace('/', '_')}.dmr"
    keep = os.environ.get("DMR_BIG_KEEP") == "1"
    try:
        print(f"[big] workdir={d} target={target} bytes ({SIZE_SPEC})")
        t0 = time.time()
        g = run([DMRCTL, "genbig", str(big), SIZE_SPEC], timeout=900)
        gen_dt = time.time() - t0
        assert g.returncode == 0, f"genbig rc={g.returncode}\n{g.stderr[-1500:]}"
        gen_info = json.loads(g.stdout.strip().splitlines()[-1])
        size = big.stat().st_size
        print(f"[big] generated {size} bytes in {gen_dt:.1f}s, "
              f"records={gen_info['records']}, frame={gen_info['record_frame_bytes']}B")
        assert abs(size - target) <= 4096 or size >= target - 4096, (size, target)
        assert size >= target - 4096

        # 真实大文件上的首结果延迟 (只读第一个帧)
        t0 = time.time()
        p = run([DMRCTL, "read", str(big), "--limit", "1"], timeout=120)
        first_dt = time.time() - t0
        assert p.returncode == 0, f"first read rc={p.returncode}\n{p.stderr[-800:]}"
        first = json.loads(p.stdout.strip().splitlines()[0])
        assert first["record"]["seq"] == 1
        assert 0 < first["offset"] < 4096
        print(f"[big] 首个有效结果: {first_dt*1000:.0f}ms, "
              f"首记录偏移={first['offset']} (文件 {size/1024**3:.2f} GiB)")
        assert first_dt < 30, first_dt

        # FIFO 慢写者证明流式语义
        fifo_first_result(d)

        # 全量扫描 + 内存红线
        t0 = time.time()
        summary, rss, scan_real, _timeerr = measure_scan_rss(big)
        scan_dt = time.time() - t0
        print(f"[big] scan: {summary['records']} records, "
              f"diag={summary['diagnostics']}, {scan_dt:.1f}s "
              f"(time real {scan_real}s), peak RSS={rss/1024/1024:.2f} MiB "
              f"(limit 48 MiB)")
        assert summary["diagnostics"] == 0, summary
        assert summary["records"] == gen_info["records"], "record count mismatch"
        min_records = 10_000_000 if target >= 2 * 1024 ** 3 else 100_000
        assert summary["records"] > min_records, summary["records"]
        assert rss <= RSS_LIMIT_BYTES, (
            f"peak RSS {rss/1024/1024:.1f} MiB exceeds 48 MiB")

        # 再用 read 全量跑一遍到 /dev/null 之外? 不必; scan 已覆盖全解码+CRC。
        print("[big] PASS: 流式首结果、2GB 全量 CRC、48MB 内存预算均满足")
        return 0
    finally:
        if keep:
            print(f"[big] DMR_BIG_KEEP=1, 保留 {d}")
        else:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
