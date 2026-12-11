"""
dmr_ref.py — DMR 线格式的独立 Python 参考实现 (仅标准库)。

与 C 实现分开编写, 用于黑盒交叉验证: Python 按 docs/FORMAT.md 造档,
C 的 dmrctl 读取; C 转存产物再由本模块解析核对。
"""
import struct
import zlib
from pathlib import Path

MAGIC = b"DMRB"

T_HEADER = 0x0001
T_END = 0x0002
T_RECORD = 0x0010
T_INSTRUMENT = 0x0020
T_UNKNOWN_BASE = 0x0030

MAX_FRAME_PAYLOAD = 16 << 20

# 与 C 侧 dmr_precision_table 对应的 48 档: (code, mantissa, exp, digits, name)
PRECISIONS = [
    (1, 1, 1, 0, "10 m"), (2, 2, 1, 0, "20 m"), (3, 5, 1, 0, "50 m"),
    (4, 1, 0, 0, "1 m"), (5, 2, 0, 0, "2 m"), (6, 5, 0, 0, "5 m"),
    (7, 1, -1, 1, "0.1 m (1 dm)"), (8, 2, -1, 1, "0.2 m"),
    (9, 5, -1, 1, "0.5 m"),
    (10, 1, -2, 2, "0.01 m (1 cm)"), (11, 2, -2, 2, "0.02 m (2 cm)"),
    (12, 5, -2, 2, "0.05 m (5 cm)"), (13, 4, -2, 2, "4 cm"),
    (14, 1, -3, 3, "1 mm"), (15, 2, -3, 3, "2 mm"), (16, 5, -3, 3, "5 mm"),
    (17, 4, -3, 3, "4 mm"), (18, 25, -3, 3, "2.5 cm"),
    (19, 1, -4, 4, "0.1 mm"), (20, 2, -4, 4, "0.2 mm"),
    (21, 5, -4, 4, "0.5 mm"), (22, 4, -4, 4, "0.4 mm"),
    (23, 25, -4, 4, "2.5 mm"),
    (24, 1, -5, 5, "0.01 mm (10 um)"), (25, 2, -5, 5, "20 um"),
    (26, 5, -5, 5, "50 um"), (27, 4, -5, 5, "40 um"),
    (28, 25, -5, 5, "0.25 mm"),
    (29, 1, -6, 6, "1 um"), (30, 2, -6, 6, "2 um"),
    (31, 5, -6, 6, "5 um"), (32, 4, -6, 6, "4 um"), (33, 25, -6, 6, "25 um"),
    (34, 1, -7, 7, "0.1 um"), (35, 2, -7, 7, "0.2 um"),
    (36, 5, -7, 7, "0.5 um"), (37, 4, -7, 7, "0.4 um"),
    (38, 25, -7, 7, "2.5 um"),
    (39, 1, -8, 8, "10 nm"), (40, 2, -8, 8, "20 nm"), (41, 5, -8, 8, "50 nm"),
    (42, 1, -9, 9, "0.1 nm"), (43, 2, -9, 9, "0.2 nm"),
    (44, 5, -9, 9, "0.5 nm"),
    (45, 1, 2, 0, "100 m"), (46, 2, 2, 0, "200 m"), (47, 5, 2, 0, "500 m"),
    (48, 25, -9, 9, "2.5 nm"),
]
PREC_BY_CODE = {p[0]: p for p in PRECISIONS}


def crc32(data: bytes) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF


def enc_dec(mant: int, exp: int) -> bytes:
    return struct.pack("<q b", mant, exp)


def dec_dec(b: bytes, off: int):
    mant = struct.unpack_from("<q", b, off)[0]
    exp = struct.unpack_from("<b", b, off + 8)[0]
    return (mant, exp), off + 9


def enc_str(s) -> bytes:
    if isinstance(s, str):
        b = s.encode("utf-8")
    else:
        b = bytes(s)
    return struct.pack("<H", len(b)) + b


def dec_str(b: bytes, off: int):
    (n,) = struct.unpack_from("<H", b, off)
    off += 2
    return b[off:off + n].decode("utf-8"), off + n


def build_frame(t: int, payload: bytes, flags: int = 0) -> bytes:
    hdr = struct.pack("<HHI", t, flags, len(payload))
    return MAGIC + hdr + payload + struct.pack("<I", crc32(hdr + payload))


def build_header(info: dict) -> bytes:
    p = struct.pack("<HH", info.get("schema", 1), info.get("flags", 0))
    p += enc_str(info["batch_id"])
    p += enc_str(info.get("batch_name", ""))
    p += enc_str(info.get("instrument_id", ""))
    p += struct.pack("<q", info.get("created_ms", 0))
    return build_frame(T_HEADER, p)


def build_end(count: int) -> bytes:
    return build_frame(T_END, struct.pack("<HQ", 1, count))


def build_record(r: dict) -> bytes:
    qm, qe = r["q"]
    om, oe = r["origin"]["off"]
    p = struct.pack("<HH", 1, r.get("flags", 0))
    p += struct.pack("<Q", r["seq"])
    p += struct.pack("<q", r["ts"])
    p += struct.pack("<H", r["code"])
    p += enc_dec(qm, qe)
    p += struct.pack("<B", r.get("digits", PREC_BY_CODE[r["code"]][3]))
    p += struct.pack("<ii", r["mul"][0], r["mul"][1])
    p += struct.pack("<B", r["origin"]["kind"])
    p += enc_dec(om, oe)
    p += enc_str(r["origin"].get("label", ""))
    rm, re = r["reading"]
    p += enc_dec(rm, re)
    p += enc_str(r.get("tag", ""))
    return build_frame(T_RECORD, p)


def build_instrument(inst: dict, desc: bytes) -> bytes:
    p = struct.pack("<HH", inst.get("schema", 1), inst["kind"])
    p += enc_str(inst["instrument_id"])
    p += enc_str(inst.get("model", ""))
    p += struct.pack("<I", len(desc))
    p += desc
    return build_frame(T_INSTRUMENT, p)


def make_record(i: int, prec, *, seq=None, ts=None, mul=None, origin=None,
                 reading=None, tag=""):
    """按第 i 档精度造一条字段齐全且有辨识度的记录。"""
    code, pm, pe, digits, _name = prec
    if mul is None:
        mul = [(1, 1), (10, 1), (1, 10), (2, 1), (3, 2)][i % 5]
    if origin is None:
        kind = i % 3
        if kind == 0:
            origin = {"kind": 0, "off": (0, 0), "label": ""}
        elif kind == 1:
            origin = {"kind": 1, "off": (2500 + i, -3), "label": "控制点 P-%02d" % i}
        else:
            origin = {"kind": 2, "off": (1000, -3), "label": "批次原点 O1"}
    if reading is None:
        reading = (12000000 + i * 137, -6)
    return {
        "seq": seq if seq is not None else i + 1,
        "ts": ts if ts is not None else 1700000000000 + i * 1000,
        "code": code, "q": (pm, pe), "digits": digits,
        "mul": mul, "origin": origin, "reading": reading, "tag": tag,
    }


def build_archive_bytes(info: dict, items) -> bytes:
    """items: ('rec', r) / ('inst', inst_dict, desc_bytes) /
       ('raw', type, flags, payload_bytes)。自动加头和 END(记录数)。"""
    out = bytearray()
    out += build_header(info)
    nrec = 0
    for item in items:
        kind = item[0]
        if kind == "rec":
            out += build_record(item[1])
            nrec += 1
        elif kind == "inst":
            out += build_instrument(item[1], item[2])
        elif kind == "raw":
            _, t, flags, payload = item
            out += build_frame(t, payload, flags)
        else:
            raise ValueError(kind)
    out += build_end(nrec)
    return bytes(out)


def parse_frames(data: bytes):
    """顺序走帧; 遇到坏魔数/截断返回已解析帧加一个 problem 字典。"""
    frames = []
    off = 0
    n = len(data)
    while off < n:
        if data[off:off + 4] != MAGIC:
            frames.append({"kind": "bad_magic", "offset": off})
            break
        if off + 12 > n:
            frames.append({"kind": "truncated_header", "offset": off})
            break
        t, flags, L = struct.unpack_from("<HHI", data, off + 4)
        if L > MAX_FRAME_PAYLOAD or off + 16 + L > n:
            frames.append({"kind": "truncated_frame", "offset": off,
                           "type": t, "length": L,
                           "available": n - off - 12})
            break
        payload = data[off + 12:off + 12 + L]
        (crc_w,) = struct.unpack_from("<I", data, off + 12 + L)
        crc_c = crc32(data[off + 4:off + 12] + payload)
        frames.append({
            "kind": "frame", "type": t, "flags": flags,
            "offset": off, "length": 16 + L, "payload": payload,
            "crc_ok": crc_w == crc_c,
        })
        off += 16 + L
    return frames


def dmrctl_path() -> str:
    import os
    env = os.environ.get("DMRCTL")
    if env:
        return env
    return str(Path(__file__).resolve().parents[1] / "build" / "dmrctl")
