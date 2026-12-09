#!/usr/bin/env python3
"""
Malformed / adversarial archive tests for the ZARC decoder.

Every generated archive must be REJECTED (non-zero exit) by `zarc test`
and, where applicable, `zarc unpack` must leave no partial files behind.
A valid archive round trip is included as the positive control.

Runs entirely from the repository root using only the built ./zarc binary
and the Python standard library.
"""
import os
import struct
import subprocess
import sys
import tempfile
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ZARC = os.path.join(ROOT, "zarc")

MAGIC = b"ZARC1\x00\x01\x02"
HEADER_SIZE = 28
ENTRY_FIXED = 25
TYPE_FILE = 1
TYPE_DIR = 2


def run(args, **kw):
    return subprocess.run([ZARC] + args, capture_output=True, text=True, **kw)


def entry(type_, path, size, csize, dcrc, payload=b"", mode=0o644):
    pb = path.encode()
    hdr = struct.pack("<BHHQQI", type_, len(pb), mode, size, csize, dcrc)
    return hdr + pb + payload


def make_archive(entries, total_u=None, total_c=None, body_crc=None,
                 file_crc=None, declared_size=None, magic=MAGIC,
                 version=1, nentries_override=None):
    body = b"".join(entries)
    if total_u is None:
        total_u = sum(e_size(e) for e in entries)
    if total_c is None:
        total_c = sum(e_csize(e) for e in entries)
    if body_crc is None:
        body_crc = zlib.crc32(body) & 0xFFFFFFFF
    footer = struct.pack("<QQI", total_u, total_c, body_crc)
    pre_crc = HEADER_SIZE + len(body) + len(footer)
    if nentries_override is None:
        nentries_override = len(entries)
    hdr = bytearray(HEADER_SIZE)
    hdr[0:8] = magic
    struct.pack_into("<I", hdr, 8, 0)
    struct.pack_into("<I", hdr, 12, version)
    struct.pack_into("<Q", hdr, 16,
                     declared_size if declared_size is not None else pre_crc + 4)
    struct.pack_into("<I", hdr, 24, nentries_override)
    blob = bytes(hdr) + body + footer
    if file_crc is None:
        file_crc = zlib.crc32(blob) & 0xFFFFFFFF
    return blob + struct.pack("<I", file_crc)


def e_size(e):
    return struct.unpack_from("<Q", e, 5)[0]


def e_csize(e):
    return struct.unpack_from("<Q", e, 13)[0]


results = {'pass': 0, 'fail': 0}


def check(name, cond, detail=""):
    if cond:
        results['pass'] += 1
        print(f"  ok   {name}")
    else:
        results['fail'] += 1
        print(f"  FAIL {name} {detail}")


def expect_reject(name, blob, expect_unpack_clean=True):
    with tempfile.TemporaryDirectory() as td:
        arc = os.path.join(td, "a.zarc")
        with open(arc, "wb") as f:
            f.write(blob)
        t = run(["test", arc])
        rejected = t.returncode != 0
        check(name + " [test rejects]", rejected,
              f"rc={t.returncode} out={t.stdout!r} err={t.stderr!r}")
        if expect_unpack_clean:
            dest = os.path.join(td, "out")
            u = run(["unpack", arc, dest])
            no_residue = not os.path.exists(dest) or \
                (os.path.isdir(dest) and
                 not any(os.scandir(dest)) and
                 # destination dir itself may be created empty; that is fine
                 all(len(files) == 0 for _, _, files in os.walk(dest)))
            check(name + " [unpack rejects & no partial files]",
                  u.returncode != 0 and no_residue,
                  f"rc={u.returncode} err={u.stderr!r}")


def main():
    if not os.path.exists(ZARC):
        print("build ./zarc first (run make)", file=sys.stderr)
        return 2

    print("== positive control: valid round trip ==")
    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "src")
        os.makedirs(os.path.join(src, "sub"))
        with open(os.path.join(src, "a.txt"), "wb") as f:
            f.write(b"hello world\n" * 100)
        with open(os.path.join(src, "sub", "b.bin"), "wb") as f:
            f.write(os.urandom(5000))
        arc = os.path.join(td, "good.zarc")
        r = run(["pack", "-L", "6", src, arc])
        check("pack succeeds", r.returncode == 0, r.stderr)
        r = run(["test", arc])
        check("valid archive accepted", r.returncode == 0, r.stderr)
        dest = os.path.join(td, "restored")
        r = run(["unpack", arc, dest])
        check("valid unpack succeeds", r.returncode == 0, r.stderr)
        same = True
        for root, _, files in os.walk(src):
            for fn in files:
                rel = os.path.relpath(os.path.join(root, fn), src)
                a = open(os.path.join(root, fn), "rb").read()
                b = open(os.path.join(dest, rel), "rb").read()
                same &= (a == b)
        check("byte-identical restore", same)

    print("== malformed headers ==")
    expect_reject("bad magic", b"XXXX" + b"\x00" * 100)
    expect_reject("truncated header", MAGIC + b"\x00" * 10)
    expect_reject("unsupported version",
                   make_archive([], version=99, declared_size=52))
    expect_reject("declared size mismatch",
                   make_archive([entry(TYPE_DIR, "d", 0, 0, 0)],
                                declared_size=999999))
    expect_reject("zero entry count",
                   make_archive([], nentries_override=0, declared_size=52))
    expect_reject("entry count too large",
                   make_archive([entry(TYPE_DIR, "d", 0, 0, 0)],
                                nentries_override=0xFFFFFFFF,
                                declared_size=52))

    print("== corrupt checksums ==")
    good = make_archive([entry(TYPE_FILE, "f", 5, 5,
                               zlib.crc32(b"hello") & 0xFFFFFFFF,
                               payload=b"\x00" * 5)])
    corrupt = bytearray(good)
    corrupt[40] ^= 0xFF                      # flip a payload byte
    expect_reject("flipped payload byte (file CRC catches)", bytes(corrupt))
    # Force a wrong trailing file CRC while keeping structure parseable.
    bad_crc = bytearray(good)
    bad_crc[-1] ^= 0x01
    expect_reject("wrong trailing file CRC", bytes(bad_crc))

    print("== path traversal / unsafe names ==")
    expect_reject("absolute path",
                   make_archive([entry(TYPE_FILE, "/etc/passwd", 0, 0, 0)]))
    expect_reject("parent traversal",
                   make_archive([entry(TYPE_FILE, "../escape", 0, 0, 0)]))
    expect_reject("embedded traversal",
                   make_archive([entry(TYPE_FILE, "a/../../x", 0, 0, 0)]))
    expect_reject("backslash path",
                   make_archive([entry(TYPE_FILE, "a\\b", 0, 0, 0)]))
    expect_reject("empty path",
                   make_archive([entry(TYPE_FILE, "", 0, 0, 0)]))

    print("== length / overflow fields ==")
    huge = (1 << 63)
    expect_reject("huge declared entry size",
                   make_archive([entry(TYPE_FILE, "f", huge, 10, 0)]))
    expect_reject("csize larger than archive",
                   make_archive([entry(TYPE_FILE, "f", 10, 1 << 40, 0)]))
    expect_reject("zero csize with nonzero size",
                   make_archive([entry(TYPE_FILE, "f", 100, 0, 0)]))
    expect_reject("unknown entry type",
                   make_archive([entry(99, "f", 0, 0, 0)]))

    print("== zip bomb: extreme claimed ratio ==")
    # Tiny payload, enormous claimed size (decompression bomb signature).
    expect_reject("compression ratio bomb (1MB csize -> huge size)",
                   make_archive([entry(TYPE_FILE, "bomb", 1 << 40, 1 << 20,
                                       0, payload=b"\x00" * (1 << 12))]))

    print("== deep nesting / limits via CLI flags ==")
    with tempfile.TemporaryDirectory() as td:
        arc = os.path.join(td, "a.zarc")
        with open(arc, "wb") as f:
            f.write(make_archive([entry(TYPE_DIR, "d", 0, 0, 0)]))
        r = run(["test", "--max-entries", "0", arc])
        check("max-entries limit enforced", r.returncode != 0, r.stderr)
        r = run(["test", "--max-path", "1", arc])
        check("max-path limit enforced", r.returncode != 0, r.stderr)
        r = run(["test", "--max-archive", "10", arc])
        check("max-archive limit enforced", r.returncode != 0, r.stderr)

    print("== truncation at every boundary ==")
    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "src")
        os.makedirs(src)
        with open(os.path.join(src, "x"), "wb") as f:
            f.write(b"some content here " * 50)
        arc = os.path.join(td, "g.zarc")
        run(["pack", src, arc])
        data = open(arc, "rb").read()
        # Truncate at several points; every cut must be rejected safely.
        for cut in (HEADER_SIZE, len(data) - 1, len(data) - 4,
                    len(data) // 2, len(data) - 24):
            with tempfile.TemporaryDirectory() as td2:
                tarc = os.path.join(td2, "t.zarc")
                with open(tarc, "wb") as f:
                    f.write(data[:cut])
                r = run(["test", tarc])
                check(f"truncation at byte {cut} rejected",
                      r.returncode != 0, r.stderr)

    print()
    print("PASS=%d FAIL=%d" % (results['pass'], results['fail']))
    return 1 if results['fail'] else 0


if __name__ == "__main__":
    sys.exit(main())
