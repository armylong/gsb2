#!/usr/bin/env python3
"""独立 WVPK 参考校验器(不依赖 libwvpk, 纯标准库实现)。

职责:
  1. 独立解析容器格式, 复算文件头 CRC、通道表 CRC、每条记录负载 CRC
     与尾部冗余 CRC, 与 C 实现的结论交叉印证;
  2. 用与 C 侧完全相同的确定性样本公式逐值复核(可按比例抽样);
  3. 独立实现帧范围查询, 可与 `wvpk window --json` 的输出逐段比对;
  4. 截断/损坏时只报告完整确认的记录, 显式给出不可读字节区间。

退出码与 CLI 一致: 0 正常, 1 IO 错误, 2 参数错误, 3 存在损坏, 4 数据不符。
"""
import argparse
import json
import os
import struct
import sys
import zlib

FILE_MAGIC = b"WVPK1HDR"
REC_MAGIC = b"WVPK1REC"
FILE_HDR_SIZE = 96
REC_HDR_SIZE = 32
CRC_SIZE = 4
CHUNK = 1 << 20  # 1 MiB 流式读取, 内存与文件大小无关

EXIT_DAMAGE = 3
EXIT_MISMATCH = 4


def synth_sample(frame: int, channel: int) -> int:
    """必须与 cli.c / wvpk_tests.c 中的公式逐值一致(uint32 模运算)。"""
    f = frame & 0xFFFFFFFF
    v = (f * 1103515245 + 12345 + (channel + 1) * 2654435761) & 0xFFFFFFFF
    v ^= v >> 15
    v = (v * 2246822519) & 0xFFFFFFFF
    v ^= v >> 13
    raw = v & 0xFFFF
    return raw - 0x10000 if raw >= 0x8000 else raw


class WvpkError(Exception):
    pass


class ParsedFile:
    def __init__(self, path):
        self.path = path
        self.file_size = os.path.getsize(path)
        self.f = open(path, "rb")
        self.damage = []          # (offset, length, reason)
        self.records = []         # dict: frame_index, n_frames, offsets...
        self._parse_header()
        self._parse_records()

    def _read_exact(self, n, off):
        self.f.seek(off)
        data = self.f.read(n)
        if len(data) != n:
            raise WvpkError(
                f"short read at {off}: want {n}, got {len(data)}")
        return data

    def _parse_header(self):
        if self.file_size < FILE_HDR_SIZE:
            raise WvpkError("file smaller than header")
        hdr = self._read_exact(FILE_HDR_SIZE, 0)
        if hdr[:8] != FILE_MAGIC:
            raise WvpkError("bad file magic")
        if zlib.crc32(hdr[:92]) & 0xFFFFFFFF != struct.unpack_from("<I", hdr, 92)[0]:
            raise WvpkError("file header crc mismatch")
        (self.version, self.rate, self.nch, self.sample_type,
         data_start, table_len, table_crc) = struct.unpack_from("<IIIIQII", hdr, 8)
        if self.version != 1 or self.sample_type != 1 or self.rate == 0:
            raise WvpkError("unsupported header fields")
        if not 1 <= self.nch <= 256:
            raise WvpkError("bad channel count")
        if data_start != FILE_HDR_SIZE + table_len or data_start > self.file_size:
            raise WvpkError("bad data_start")
        table = self._read_exact(table_len, FILE_HDR_SIZE)
        if zlib.crc32(table) & 0xFFFFFFFF != table_crc:
            raise WvpkError("channel table crc mismatch")
        self.names, p = [], 0
        for _ in range(self.nch):
            nl = table[p]
            p += 1
            if nl == 0 or p + nl + 1 > table_len:
                raise WvpkError("bad channel name entry")
            self.names.append(table[p:p + nl].decode("utf-8"))
            p += nl
            if table[p] != 0:
                raise WvpkError("bad name padding")
            p += 1
        if p != table_len:
            raise WvpkError("trailing channel table bytes")
        self.data_start = data_start

    def _stream_crc(self, off, length):
        crc = 0
        left, pos = length, off
        while left:
            chunk = min(CHUNK, left)
            buf = self._read_exact(chunk, pos)
            crc = zlib.crc32(buf, crc)
            pos += chunk
            left -= chunk
        return crc & 0xFFFFFFFF

    def _parse_records(self):
        cursor = self.data_start
        while cursor < self.file_size:
            head = self.f
            head.seek(cursor)
            rh = head.read(REC_HDR_SIZE)
            if len(rh) < REC_HDR_SIZE:
                self.damage.append(
                    (cursor, self.file_size - cursor,
                     "truncated record header at end of file"))
                break
            if rh[:8] != REC_MAGIC:
                raise WvpkError(
                    f"unparseable bytes at {cursor} (resync not implemented "
                    "in reference parser; C reader handles this case)")
            reserved = struct.unpack_from("<I", rh, 28)[0]
            if reserved != 0:
                raise WvpkError(f"bad reserved field at {cursor}")
            frame_index, n_frames, n_ch, payload_crc = struct.unpack_from(
                "<QIII", rh, 8)
            if n_frames == 0 or n_ch != self.nch:
                raise WvpkError(f"invalid record fields at {cursor}")
            payload_bytes = n_frames * n_ch * 2
            total = REC_HDR_SIZE + payload_bytes + CRC_SIZE
            if cursor + total > self.file_size:
                self.damage.append(
                    (cursor, self.file_size - cursor,
                     "record length exceeds file (truncated)"))
                break
            payload_off = cursor + REC_HDR_SIZE
            actual_crc = self._stream_crc(payload_off, payload_bytes)
            tail = struct.unpack_from(
                "<I", self._read_exact(4, payload_off + payload_bytes))[0]
            if actual_crc != payload_crc or tail != payload_crc:
                self.damage.append(
                    (cursor, total, "payload crc mismatch, record discarded"))
                cursor += total
                continue
            self.records.append({
                "frame_index": frame_index,
                "n_frames": n_frames,
                "byte_offset": cursor,
                "payload_offset": payload_off,
                "payload_bytes": payload_bytes,
            })
            cursor += total

    def verify_values(self, sample_every):
        """逐值复核; sample_every>1 时按记录号抽样。"""
        bad = 0
        checked_records = 0
        for idx, rec in enumerate(self.records):
            if sample_every > 1 and idx % sample_every:
                continue
            checked_records += 1
            nch = self.nch
            left = rec["payload_bytes"]
            pos = rec["payload_offset"]
            frame = rec["frame_index"]
            sample_idx = 0
            while left:
                chunk = min(CHUNK, left)
                buf = self._read_exact(chunk, pos)
                vals = struct.unpack("<%dh" % (chunk // 2), buf)
                for v in vals:
                    f = frame + sample_idx // nch
                    c = sample_idx % nch
                    if v != synth_sample(f, c):
                        bad += 1
                        if bad <= 5:
                            print(f"  mismatch frame={f} ch={c}: "
                                  f"got {v} expect {synth_sample(f, c)}",
                                  file=sys.stderr)
                    sample_idx += 1
                pos += chunk
                left -= chunk
        return checked_records, bad

    def query(self, start_frame, end_frame):
        segs, gaps = [], []
        cursor = start_frame
        for rec in self.records:
            r_end = rec["frame_index"] + rec["n_frames"]
            if r_end <= start_frame or rec["frame_index"] >= end_frame:
                continue
            lo = max(rec["frame_index"], start_frame)
            hi = min(r_end, end_frame)
            skip = (lo - rec["frame_index"]) * self.nch * 2
            segs.append({
                "frame": lo,
                "n_frames": hi - lo,
                "payload_offset": rec["payload_offset"] + skip,
                "byte_length": (hi - lo) * self.nch * 2,
            })
        segs.sort(key=lambda s: s["frame"])
        for s in segs:
            if s["frame"] > cursor:
                gaps.append((cursor, s["frame"]))
            cursor = max(cursor, s["frame"] + s["n_frames"])
        if cursor < end_frame:
            gaps.append((cursor, end_frame))
        return segs, gaps

    def close(self):
        self.f.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--sample-every", type=int, default=1,
                    help="每 N 条记录逐值复核 1 条(CRC 始终全量)")
    ap.add_argument("--window", nargs=2, metavar=("START_FRAME", "END_FRAME"),
                    type=int)
    ap.add_argument("--cli-json",
                    help="wvpk window --json 的输出文件, 用于交叉比对")
    args = ap.parse_args()

    try:
        pf = ParsedFile(args.file)
    except WvpkError as e:
        print(f"FATAL {args.file}: {e}", file=sys.stderr)
        return 1

    print(f"file={args.file}")
    print(f"size={pf.file_size} rate={pf.rate} channels={pf.nch} "
          f"names={pf.names}")
    print(f"confirmed_records={len(pf.records)} damage_ranges={len(pf.damage)}")
    for off, length, reason in pf.damage:
        print(f"  damage [{off}, +{length}) {reason}")

    checked, bad = pf.verify_values(args.sample_every)
    print(f"value_checked_records={checked} value_mismatches={bad}")

    rc = 0
    if pf.damage:
        rc = EXIT_DAMAGE
    if bad:
        rc = EXIT_MISMATCH

    if args.window:
        sf, ef = args.window
        segs, gaps = pf.query(sf, ef)
        print(f"window [{sf}, {ef}): segments={len(segs)} gaps={len(gaps)}")
        for s in segs:
            print(f"  seg frame={s['frame']} n={s['n_frames']} "
                  f"off={s['payload_offset']} bytes={s['byte_length']}")
        for g0, g1 in gaps:
            print(f"  gap [{g0}, {g1}) width={g1 - g0}")

        if args.cli_json:
            with open(args.cli_json) as fp:
                cli = json.load(fp)
            if cli["start_frame"] != sf or cli["end_frame"] != ef:
                print("CLI json window bounds differ", file=sys.stderr)
                rc = EXIT_MISMATCH
            if len(cli["segments"]) != len(segs):
                print("segment count differs from CLI", file=sys.stderr)
                rc = EXIT_MISMATCH
            for a, b in zip(cli["segments"], segs):
                if (a["frame"] != b["frame"] or
                        a["n_frames"] != b["n_frames"] or
                        a["payload_offset"] != b["payload_offset"] or
                        a["byte_length"] != b["byte_length"]):
                    print(f"segment differs: cli={a} ref={b}", file=sys.stderr)
                    rc = EXIT_MISMATCH
            if len(cli["gaps"]) != len(gaps):
                print("gap count differs from CLI", file=sys.stderr)
                rc = EXIT_MISMATCH
            for a, (g0, g1) in zip(cli["gaps"], gaps):
                if a["start_frame"] != g0 or a["end_frame"] != g1:
                    print(f"gap differs: cli={a} ref=({g0},{g1})",
                          file=sys.stderr)
                    rc = EXIT_MISMATCH
            if rc == 0:
                print("cli-json cross-check: OK")

    pf.close()
    print("RESULT:", "OK" if rc == 0 else
          ("DAMAGE" if rc == EXIT_DAMAGE else "MISMATCH"))
    return rc


if __name__ == "__main__":
    sys.exit(main())
