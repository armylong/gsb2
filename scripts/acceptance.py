#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
rpack 端到端验收 + 2GB 规模/内存/体积门禁。

用法:
  python3 scripts/acceptance.py --quick   # 功能/对抗/改名保元数据(秒级)
  python3 scripts/acceptance.py --full     # quick + 2GiB 参考数据规模验收
  python3 scripts/acceptance.py            # 默认 --quick

产物:
  records/acceptance-quick.json / acceptance-full.json
  records/acceptance-report.md             # 人读汇总(复现证据)
所有大规模中间数据放在 tmp/acceptance(已被 .gitignore 忽略), full 结束后清理。
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "build" / "rpack"
WORK = ROOT / "tmp" / "acceptance"
RECORDS = ROOT / "records"
MIB = 1024 ** 2
GIB = 1024 ** 3
MEM_LIMIT = 96 * MIB
SIZE_RATIO_LIMIT = 0.40

# ---------------------------------------------------------------- 基础工具

class Report:
    def __init__(self, mode):
        self.mode = mode
        self.checks = []
        self.metrics = {}
        self.t0 = time.time()

    def check(self, name, ok, detail=""):
        self.checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})
        print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f" -- {detail}" if detail else ""),
              flush=True)
        return bool(ok)

    def fail(self, name, detail):
        self.check(name, False, detail)
        raise AssertionError(f"{name}: {detail}")

    def all_ok(self):
        return all(c["ok"] for c in self.checks)

    def write_json(self):
        RECORDS.mkdir(exist_ok=True)
        out = {
            "mode": self.mode,
            "elapsed_sec": round(time.time() - self.t0, 2),
            "metrics": self.metrics,
            "checks": self.checks,
            "all_ok": self.all_ok(),
        }
        (RECORDS / f"acceptance-{self.mode}.json").write_text(
            json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
        return out


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def det_bytes(seed, n):
    """确定性伪随机字节: 同 seed+长度必然同字节(用于构造跨版本相同附件)。"""
    import random
    return random.Random(seed).randbytes(n)


def run_cli(args, timeout=1800):
    p = subprocess.run([str(BIN)] + args, capture_output=True, text=True, timeout=timeout)
    return p


def run_json(args, timeout=1800):
    p = run_cli(args + ["--json"], timeout=timeout)
    try:
        data = json.loads(p.stdout)
    except Exception:
        data = None
    return p, data


def time_rss_bytes(args, timeout=1800):
    """用 macOS /usr/bin/time -l 独立测量子进程峰值 RSS; 不可用时返回 None。"""
    time_bin = "/usr/bin/time"
    if not Path(time_bin).exists():
        return None
    p = subprocess.run([time_bin, "-l", str(BIN)] + args,
                        capture_output=True, text=True, timeout=timeout)
    err = p.stderr
    # macOS BSD time -l: "  9863168  maximum resident set size" (单位字节)
    m = re.search(r"(\d+)\s+maximum resident set size(?:\s*\(bytes\))?\s*$",
                  err, re.MULTILINE)
    if m:
        return int(m.group(1))
    m = re.search(r"Maximum resident set size \(kbytes\):\s*(\d+)", err)
    if m:
        return int(m.group(1)) * 1024
    return None


def parse_header(path):
    with open(path, "rb") as f:
        h = f.read(64)
    magic, version, hsize, idx_off, idx_len, idx_crc, flags = struct.unpack(
        "<8sIIQQII", h[:40])
    return {"magic": magic, "version": version, "header_size": hsize,
            "index_offset": idx_off, "index_length": idx_len,
            "index_crc": idx_crc, "flags": flags, "size": Path(path).stat().st_size}


def version_manifest(vdir):
    return json.loads((Path(vdir) / "_version.json").read_text(encoding="utf-8"))


def exported_hashes(vdir):
    """返回 {原始附件名: (ok, sha256或None, output)}。"""
    vm = version_manifest(vdir)
    out = {}
    for a in vm["attachments"]:
        if a.get("ok"):
            fp = Path(vdir) / a["output"]
            out[a["name"]] = (True, sha256_file(fp), a["output"])
        else:
            out[a["name"]] = (False, None, a.get("output", ""))
    return out


# ---------------------------------------------------------------- quick 场景

def build_quick_fixture(root: Path):
    ref = root / "ref"
    (ref / "uv").mkdir(parents=True)
    (ref / "shared").mkdir(parents=True)
    (ref / "weird").mkdir(parents=True)

    old_uv = det_bytes(0x11, 200_000)
    new_uv = det_bytes(0x22, 230_000)
    diag = det_bytes(0x33, 300_000)
    weird_a = det_bytes(0x61, 1234)
    weird_b = det_bytes(0x62, 2345)
    gbk_desc = "紫外光谱旧版说明".encode("gbk")

    (ref / "uv" / "uv_v1.png").write_bytes(old_uv)
    (ref / "uv" / "uv_v2.png").write_bytes(new_uv)
    (ref / "shared" / "diagram.png").write_bytes(diag)
    (ref / "shared" / "diagram_copy.png").write_bytes(diag)  # 不同路径同内容
    (ref / "weird" / "a.bin").write_bytes(weird_a)
    (ref / "weird" / "b.bin").write_bytes(weird_b)
    (ref / "empty1.bin").write_bytes(b"")
    (ref / "empty2.bin").write_bytes(b"")

    manifest = {
        "reports": [
            {"id": "R-UV", "name": "紫外实验报告", "versions": [
                {"id": "v1", "attachments": [
                    {"name": "紫外图.png", "file": "uv/uv_v1.png",
                     "description": "换图前的旧紫外图"},
                    {"name": "说明图.svg", "file": "shared/diagram.png",
                     "description": "同一份说明图"},
                    {"name": "空附件.txt", "file": "empty1.bin"},
                ]},
                {"id": "v2", "attachments": [
                    {"name": "紫外图.png", "file": "uv/uv_v2.png",
                     "description": "换了一张新紫外图"},
                    {"name": "说明图.svg", "file": "shared/diagram.png"},
                    {"name": "空附件.txt", "file": "empty2.bin"},
                ]},
            ]},
            {"id": "R-DIAG", "name": "说明图复用报告", "versions": [
                {"id": "v1", "attachments": [
                    {"name": "说明图.svg", "file": "shared/diagram_copy.png"}]}]},
            {"id": "R-OTHER", "name": "跨报告同名", "versions": [
                {"id": "v1", "attachments": [
                    {"name": "紫外图.png", "file": "uv/uv_v1.png"}]}]},
            {"id": "R-EMPTY", "name": "空内容与旧说明", "versions": [
                {"id": "v1", "attachments": [
                    {"name": "空白.dat"},  # 无 file => 空内容
                    {"name": "旧版说明.txt", "file": "weird/a.bin",
                     "description": {"raw_hex": gbk_desc.hex(), "encoding": 1}}]}]},
            {"id": "R-WEIRD", "name": "怪文件名报告", "versions": [
                {"id": "v1", "attachments": [
                    {"name": "../../escape.png", "file": "weird/a.bin"},
                    {"name": "a/b:c.png", "file": "weird/b.bin"}]}]},
        ]
    }
    mp = ref / "manifest.json"
    mp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # 逻辑键 -> 源内容 sha256(归属真值)
    gt = {}
    gt[("R-UV", "v1", "紫外图.png")] = sha256_bytes(old_uv)
    gt[("R-UV", "v2", "紫外图.png")] = sha256_bytes(new_uv)
    for k in [("R-UV", "v1", "说明图.svg"), ("R-UV", "v2", "说明图.svg"),
              ("R-DIAG", "v1", "说明图.svg")]:
        gt[k] = sha256_bytes(diag)
    for k in [("R-UV", "v1", "空附件.txt"), ("R-UV", "v2", "空附件.txt"),
              ("R-EMPTY", "v1", "空白.dat")]:
        gt[k] = hashlib.sha256(b"").hexdigest()
    gt[("R-OTHER", "v1", "紫外图.png")] = sha256_bytes(old_uv)
    gt[("R-EMPTY", "v1", "旧版说明.txt")] = sha256_bytes(weird_a)
    gt[("R-WEIRD", "v1", "../../escape.png")] = sha256_bytes(weird_a)
    gt[("R-WEIRD", "v1", "a/b:c.png")] = sha256_bytes(weird_b)
    return mp, gt, gbk_desc, {
        "old_uv": sha256_bytes(old_uv), "new_uv": sha256_bytes(new_uv),
        "diag": sha256_bytes(diag), "weird_a": sha256_bytes(weird_a),
    }


def phase_quick(rp: Report):
    print("\n== Quick: 功能/归属/改名/损坏/索引对抗 ==", flush=True)
    qdir = WORK / "quick"
    if qdir.exists():
        shutil.rmtree(qdir)
    qdir.mkdir(parents=True)
    mp, gt, gbk_desc, hashes = build_quick_fixture(qdir)
    pkg = qdir / "quick.rpack"
    base = qdir / "base.rpack"

    t = time.time()
    p = run_cli(["pack", str(mp), "-o", str(pkg)], timeout=300)
    rp.metrics["quick_pack_sec"] = round(time.time() - t, 2)
    if not rp.check("pack 清单打包成功", p.returncode == 0, p.stderr.strip()[-500:]):
        raise AssertionError("pack failed")
    shutil.copyfile(pkg, base)

    p, lst = run_json(["list", str(pkg)])
    rp.check("list --json 可解析", p.returncode == 0 and lst is not None,
             (p.stderr or p.stdout)[-300:])
    rp.check("目录计数 5 报告/6 版本/12 附件",
             lst and lst["report_count"] == 5 and lst["version_count"] == 6 and
             lst["attachment_count"] == 12,
             {k: lst.get(k) if lst else None for k in
              ("report_count", "version_count", "attachment_count")})
    rp.check("内容去重为 6 个 Blob(同内容/空内容合并)",
             lst and lst["blob_count"] == 6, lst and lst["blob_count"])
    rp.check("逻辑字节=源附件总量且去重后显著更小",
             lst and lst["logical_bytes"] > lst["distinct_bytes"],
             f"logical={lst and lst['logical_bytes']} distinct={lst and lst['distinct_bytes']}")

    # 全量导出并逐条比对字节归属(核心: 旧紫外图不能被新图带回)。
    out_all = qdir / "export-all"
    p, ex = run_json(["export-all", str(base), "-o", str(out_all)], timeout=300)
    rp.check("export-all 成功(干净包)", p.returncode == 0 and ex and ex["ok"],
             (p.stderr or p.stdout)[-400:])
    rp.check("catalog.json 已写出", (out_all / "catalog.json").exists())
    bad_attr = []
    for (rid, vid, name), want in gt.items():
        vdir = out_all / rid / vid
        vm = version_manifest(vdir)
        ent = next((a for a in vm["attachments"] if a["name"] == name), None)
        if not ent or not ent.get("ok"):
            bad_attr.append(f"{rid}/{vid}/{name}: 未导出 {ent}")
            continue
        got = sha256_file(vdir / ent["output"])
        if got != want:
            bad_attr.append(f"{rid}/{vid}/{name}: 归属错误 want={want[:12]} got={got[:12]}")
    rp.check("全量导出 12 条逻辑记录字节归属全部与源一致", not bad_attr, "; ".join(bad_attr[:5]))

    # 怪文件名不得逃出导出目录。
    weird_dir = out_all / "R-WEIRD" / "v1"
    escaped = [f for f in weird_dir.rglob("*")
               if f.is_file() and not str(f.resolve()).startswith(str(out_all.resolve()))]
    rp.check("特殊附件名被安全转义且未逃出导出目录", not escaped and
             len(list(weird_dir.glob("*"))) >= 3,
             f"escaped={escaped} files={[x.name for x in weird_dir.glob('*')]}")
    desc_file = out_all / "R-UV" / "v1" / "紫外图.png.description"
    rp.check("UTF-8 可选说明随附件导出", desc_file.exists() and
             desc_file.read_bytes() == "换图前的旧紫外图".encode("utf-8"))

    # 多轮改名(只改报告名)后, 每轮都按版本核对紫外图新旧归属与旧版说明字节。
    churn_root = qdir / "churn"
    for c in range(5):
        p1 = run_cli(["rename", str(pkg), "R-UV", f"紫外报告-c{c}"])
        p2 = run_cli(["rename", str(pkg), "R-EMPTY", f"空报告-c{c}"])
        if p1.returncode != 0 or p2.returncode != 0:
            rp.check(f"第{c}轮改名成功", False, p1.stderr + p2.stderr)
            raise AssertionError("rename failed")
        for rid, vid, tag in [("R-UV", "v1", "uv1"), ("R-UV", "v2", "uv2"),
                              ("R-EMPTY", "v1", "empty")]:
            vdir = churn_root / f"c{c}" / tag
            p, j = run_json(["export", str(pkg), "-r", rid, "-v", vid, "-o", str(vdir)])
            if p.returncode != 0:
                rp.check(f" churn c{c} {rid}/{vid} 导出", False, p.stdout[-300:] + p.stderr[-300:])
                continue
            h = exported_hashes(vdir)
            if rid == "R-UV":
                want = hashes["old_uv"] if vid == "v1" else hashes["new_uv"]
                got = h.get("紫外图.png", (False, None))[1]
                rp.check(f"改名{c}后 {rid}/{vid} 紫外图字节归属"
                         f"({'旧版' if vid=='v1' else '新版'})", got == want,
                         f"got={str(got)[:12]} want={want[:12]}")
            else:
                ent = next(a for a in version_manifest(vdir)["attachments"]
                           if a["name"] == "旧版说明.txt")
                df = vdir / ent["description_file"]
                raw = df.read_bytes() if df.exists() else b""
                rp.check(f"改名{c}后旧版 GBK 说明原始字节+编码标签保留",
                         raw == gbk_desc and ent["description_encoding"] == 1,
                         f"raw={raw!r} enc={ent['description_encoding']}")
        pv, jv = run_json(["verify", str(pkg)])
        rp.check(f"改名{c}轮后整包校验通过", pv.returncode == 0 and jv and jv["ok"])
    p, lst2 = run_json(["list", str(pkg)])
    names = {r["id"]: r["name"] for r in lst2["reports"]}
    rp.check("改名生效且报告 id/计数不变",
             names.get("R-UV") == "紫外报告-c4" and names.get("R-EMPTY") == "空报告-c4"
             and lst2["attachment_count"] == 12 and lst2["blob_count"] == 6, names)

    # ---- 损坏一个共享 Blob: 隔离 + 作用域 ----
    bad = qdir / "bad.rpack"
    shutil.copyfile(base, bad)
    p, vj = run_json(["verify", str(base)])
    diag_blob = next(b for b in vj["blobs"] if b["sha256"] == hashes["diag"])
    off = diag_blob["data_offset"] + 100
    with open(bad, "r+b") as f:
        f.seek(off)
        b = f.read(1)
        f.seek(off)
        f.write(bytes([b[0] ^ 0xFF]))
    p, bv = run_json(["verify", str(bad)])
    rp.check("损坏包 verify 退出码 2 且 JSON 标记 ok=false",
             p.returncode == 2 and bv is not None and bv["ok"] is False,
             f"rc={p.returncode}")
    scope_keys = {(x["report_id"], x["version_id"], x["attachment_name"])
                  for x in bv["affected"]} if bv else set()
    expect_scope = {("R-UV", "v1", "说明图.svg"), ("R-UV", "v2", "说明图.svg"),
                    ("R-DIAG", "v1", "说明图.svg")}
    rp.check("损坏 1 个共享 Blob 且精确指出 3 条受影响记录",
             bv and bv["damaged_blob_count"] == 1 and
             bv["damaged"][0]["sha256"] == hashes["diag"] and scope_keys == expect_scope,
             f"scope={sorted(scope_keys)}")

    # 受影响版本导出: 坏附件失败、同版本好附件仍导出; JSON 带跨报告作用域。
    bv2dir = qdir / "bad-ruv-v2"
    p, exb = run_json(["export", str(bad), "-r", "R-UV", "-v", "v2", "-o", str(bv2dir)])
    h = exported_hashes(bv2dir)
    rp.check("受影响版本导出退出码 2(不静默成功)", p.returncode == 2 and exb and exb["ok"] is False)
    rp.check("同版本未损坏的新紫外图与空附件仍正确导出",
             h.get("紫外图.png", (False, None))[1] == hashes["new_uv"] and
             h.get("空附件.txt", (False, None))[1] == hashlib.sha256(b"").hexdigest(),
             str({k: v[1] for k, v in h.items()}))
    failed_names = {a["name"] for fv in exb["failed_versions"] for a in fv["failed_attachments"]}
    scope2 = {(x["report_id"], x["version_id"], x["attachment_name"])
              for x in exb["affected_scope"]}
    rp.check("导出失败清单点名坏附件并给出全部跨报告受影响范围",
             failed_names == {"说明图.svg"} and scope2 == expect_scope,
             f"failed={failed_names} scope={sorted(scope2)}")

    # 完全不依赖该 Blob 的报告照常读取。
    rodir = qdir / "bad-rother"
    p, exo = run_json(["export", str(bad), "-r", "R-OTHER", "-v", "v1", "-o", str(rodir)])
    h = exported_hashes(rodir)
    rp.check("无关报告 R-OTHER 在损坏后仍可完整导出且字节正确",
             p.returncode == 0 and h.get("紫外图.png", (False, None))[1] == hashes["old_uv"],
             p.stderr[-200:])
    rddir = qdir / "bad-rdiag"
    p, _ = run_json(["export", str(bad), "-r", "R-DIAG", "-v", "v1", "-o", str(rddir)])
    rp.check("直接依赖损坏 Blob 的 R-DIAG 导出明确失败(码 2)", p.returncode == 2)

    # ---- 索引不完整/畸形: 明确失败码, 不崩溃 ----
    hdr = parse_header(base)
    garb = qdir / "garbage.rpack"
    garb.write_bytes(b"this is definitely not an rpack package " * 8)
    p, gj = run_json(["list", str(garb)])
    rp.check("垃圾文件 -> bad_magic 退出码 3",
             p.returncode == 3 and gj and gj["error"]["code"] == "bad_magic",
             (p.stdout or p.stderr)[-200:])

    for cut in [0, 32, 63, 64, 100, hdr["index_offset"], hdr["index_offset"] + 4,
                hdr["size"] - 1]:
        if cut > hdr["size"]:
            continue
        t = qdir / f"cut_{cut}.rpack"
        shutil.copyfile(base, t)
        with open(t, "r+b") as f:
            f.truncate(cut)
        p, tj = run_json(["list", str(t)])
        code = tj["error"]["code"] if tj and "error" in tj else None
        rp.check(f"截断到 {cut} 字节给出明确索引/头失败(rc=3)",
                 p.returncode == 3 and code in ("header_truncated", "index_truncated"),
                 f"rc={p.returncode} code={code}")

    t = qdir / "indexflip.rpack"
    shutil.copyfile(base, t)
    with open(t, "r+b") as f:
        f.seek(hdr["index_offset"] + 10)
        c = f.read(1)
        f.seek(hdr["index_offset"] + 10)
        f.write(bytes([c[0] ^ 0x01]))
    p, ij = run_json(["list", str(t)])
    rp.check("索引区翻字节 -> index_crc 退出码 3",
             p.returncode == 3 and ij and ij["error"]["code"] == "index_crc",
             (p.stdout or "")[-200:])

    t = qdir / "magicflip.rpack"
    shutil.copyfile(base, t)
    with open(t, "r+b") as f:
        f.seek(0)
        f.write(b"X")
    p, mj = run_json(["list", str(t)])
    rp.check("魔数破坏 -> bad_magic",
             p.returncode == 3 and mj and mj["error"]["code"] == "bad_magic")

    # 内存自检(小夹具也记录)。
    p, ij = run_json(["info", str(base)])
    rp.metrics["quick_peak_rss_bytes"] = ij.get("peak_rss_bytes") if ij else None
    rp.check("quick 读取峰值 RSS 远低于 96MiB",
             ij and ij["peak_rss_bytes"] < MEM_LIMIT,
             f"{(ij or {}).get('peak_rss_bytes')}")

    return mp


# ---------------------------------------------------------------- 2GB 规模

def phase_full(rp: Report):
    print("\n== Full: 2GiB 参考数据 / 80% 同内容 / 体积<=40% / RSS<=96MiB ==", flush=True)
    fd = WORK / "full"
    ref = fd / "ref"
    if fd.exists():
        shutil.rmtree(fd)
    (ref / "shared").mkdir(parents=True)
    (ref / "uniq").mkdir(parents=True)
    (ref / "large").mkdir(parents=True)

    RP_N, VER_N = 400, 20
    nver = RP_N * VER_N            # 8000 个报告版本
    POOL_N, SHARED_SZ = 24, 71_582
    UNIQ_SZ = 20_135
    LARGE_N, LARGE_SZ = 4, 64 * MIB

    print("  生成共享图池(24 个规范说明图, 每个被约 1000 个版本引用)...", flush=True)
    pool = [det_bytes(0x7000 + i, SHARED_SZ) for i in range(POOL_N)]
    pool_hash = [sha256_bytes(b) for b in pool]

    print("  生成 8000 个唯一测量附件(并按引用落盘约 1.7GiB 共享副本)...", flush=True)
    # 每个版本 3 张共享图; 同一池内容按引用写成独立文件(模拟收集来的原始附件)。
    shared_assign = {}  # version_index -> [pool idx x3]
    manifest_reports = []
    expected = {}       # (rid,vid,name) -> sha
    logical_total = 0
    dup_bytes = 0

    for n in range(nver):
        r = n // VER_N
        v = n % VER_N
        rid, vid = f"R{r:03d}", f"v{v:02d}"
        pidxs = [(n) % POOL_N, (n + 5) % POOL_N, (n + 11) % POOL_N]
        shared_assign[n] = pidxs
        atts = []
        for k, pi in enumerate(pidxs):
            rel = f"shared/r{r:03d}_v{v:02d}_d{k}.bin"
            (ref / rel).write_bytes(pool[pi])
            name = f"说明图-{pi:02d}.png"
            atts.append({"name": name, "file": rel})
            expected[(rid, vid, name)] = pool_hash[pi]
            logical_total += SHARED_SZ
            dup_bytes += SHARED_SZ
        # 唯一测量附件
        udata = det_bytes(0x90000 + n, UNIQ_SZ)
        urel = f"uniq/u_{n:05d}.bin"
        (ref / urel).write_bytes(udata)
        uname = "测量数据.bin"
        atts.append({"name": uname, "file": urel,
                     "description": f"报告 {rid} 版本 {vid} 的测量记录"})
        expected[(rid, vid, uname)] = sha256_bytes(udata)
        logical_total += UNIQ_SZ
        # 前 4 个版本各加一张 64MiB 紫外大图
        if n < LARGE_N:
            ldata = det_bytes(0xA000 + n, LARGE_SZ)
            lrel = f"large/l_{n}.bin"
            (ref / lrel).write_bytes(ldata)
            lname = f"紫外大图_{n}.png"
            atts.append({"name": lname, "file": lrel})
            expected[(rid, vid, lname)] = sha256_bytes(ldata)
            logical_total += LARGE_SZ
        # 少量旧版说明(GBK 原始字节 + 编码标签 1)
        if n % 125 == 0:
            legacy = bytes.fromhex("cefc c0ed cbb5 c3f7".replace(" ", ""))
            atts[0]["description"] = {"raw_hex": legacy.hex(), "encoding": 1}
        if v == 0:
            manifest_reports.append({"id": rid, "name": f"实验报告{r:03d}",
                                    "versions": [{"id": vid, "attachments": atts}]})
        else:
            manifest_reports[-1]["versions"].append({"id": vid, "attachments": atts})

    manifest = {"reports": manifest_reports}
    mp = ref / "manifest.json"  # 清单放在素材根, file 相对它解析
    mp.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    rp.metrics["reference_logical_bytes"] = logical_total
    rp.metrics["reference_logical_gib"] = round(logical_total / GIB, 3)
    rp.metrics["duplicate_content_byte_ratio"] = round(dup_bytes / logical_total, 4)
    rp.metrics["attachment_records"] = sum(len(v["attachments"])
                                           for r in manifest_reports for v in r["versions"])
    print(f"  逻辑附件总量 {logical_total/GIB:.3f} GiB, 同内容字节占比 "
          f"{dup_bytes/logical_total:.1%}", flush=True)

    pkg = fd / "full.rpack"
    t = time.time()
    p = run_cli(["pack", str(mp), "-o", str(pkg)], timeout=3600)
    pack_sec = round(time.time() - t, 1)
    rp.metrics["full_pack_sec"] = pack_sec
    if not rp.check("2GiB 规模打包成功", p.returncode == 0, p.stderr[-800:]):
        raise AssertionError("full pack failed")

    pkg_bytes = pkg.stat().st_size
    ratio = pkg_bytes / logical_total
    rp.metrics["package_bytes"] = pkg_bytes
    rp.metrics["package_mib"] = round(pkg_bytes / MIB, 1)
    rp.metrics["package_ratio_vs_logical"] = round(ratio, 4)
    rp.check("生成包大小 <= 原附件总量 40%", ratio <= SIZE_RATIO_LIMIT,
             f"pkg={pkg_bytes/MIB:.1f} MiB ratio={ratio:.3f} (上限 0.40)")

    p, info = run_json(["info", str(pkg)], timeout=600)
    rp.check("info 统计可读且逻辑字节与构造一致",
             p.returncode == 0 and info and info["logical_bytes"] == logical_total,
             f"info={p.returncode}")
    rp.metrics["distinct_bytes"] = info["distinct_bytes"] if info else None
    rp.metrics["blob_count"] = info["blob_count"] if info else None
    rp.metrics["cli_peak_rss_bytes_info"] = info.get("peak_rss_bytes") if info else None
    rp.check("info 进程峰值 RSS <= 96MiB",
             info and info["peak_rss_bytes"] <= MEM_LIMIT,
             f"{(info or {}).get('peak_rss_bytes', 0)/MIB:.1f} MiB")

    # 独立 time -l 测量 verify(流式遍历全部去重 Blob) 与 64MiB 大图版本导出。
    rss_verify = time_rss_bytes(["verify", str(pkg)], timeout=1800)
    rp.metrics["time_l_rss_verify_bytes"] = rss_verify
    p, vj = run_json(["verify", str(pkg)], timeout=1800)
    rp.metrics["full_verify_sec"] = None
    rp.check("2GiB 包全量校验通过(8028 Blob)",
             p.returncode == 0 and vj and vj["ok"] and
             vj["blob_count"] == info["blob_count"],
             f"rc={p.returncode} damaged={vj and vj['damaged_blob_count']}")
    rp.check("verify 流式遍历峰值 RSS <= 96MiB(time -l 独立测量)",
             rss_verify is not None and rss_verify <= MEM_LIMIT,
             f"{rss_verify/MIB if rss_verify else None} MiB")

    big_dir = fd / "sample" / "R000-v0"
    t = time.time()
    rss_export = time_rss_bytes(["export", str(pkg), "-r", "R000", "-v", "v00",
                                 "-o", str(big_dir)], timeout=1800)
    export_sec = round(time.time() - t, 1)
    rp.metrics["export_large_version_sec"] = export_sec
    rp.metrics["time_l_rss_export_large_bytes"] = rss_export
    p, ej = run_json(["export", str(pkg), "-r", "R000", "-v", "v00",
                      "-o", str(fd / "sample" / "R000-v0-json")], timeout=1800)
    # 上一条 time -l 的导出目录与 --json 复跑目录不同; 用 json 复跑结果做正确性,
    # RSS 以 time -l 那次为准(同一代码路径)。
    rp.check("含 64MiB 紫外大图的指定版本导出成功",
             p.returncode == 0 and ej and ej["ok"], (p.stdout or p.stderr)[-400:])
    rp.check("大图导出峰值 RSS <= 96MiB(time -l)",
             rss_export is not None and rss_export <= MEM_LIMIT,
             f"{rss_export/MIB if rss_export else None} MiB")
    rp.metrics["cli_peak_rss_bytes_export"] = ej.get("peak_rss_bytes") if ej else None
    # 校验大图与该版本全部附件字节。
    vdir = fd / "sample" / "R000-v0-json"
    ok_hash = True
    detail = []
    for a in version_manifest(vdir)["attachments"]:
        if not a.get("ok"):
            ok_hash = False
            detail.append(f"{a['name']} 导出失败")
            continue
        got = sha256_file(vdir / a["output"])
        want = expected[("R000", "v00", a["name"])]
        if got != want:
            ok_hash = False
            detail.append(a["name"])
    rp.check("64MiB 大图版本导出字节与构造真值一致", ok_hash, ";".join(detail))

    # 随机抽 16 个版本(含普通版本)导出并逐条比对。
    rng = __import__("random").Random(50128)
    sample_ns = rng.sample(range(nver), 16)
    sample_bad = []
    for n in sample_ns:
        rid, vid = f"R{n // VER_N:03d}", f"v{n % VER_N:02d}"
        d = fd / "sample" / f"{n:05d}"
        p, j = run_json(["export", str(pkg), "-r", rid, "-v", vid, "-o", str(d)],
                        timeout=600)
        if p.returncode != 0:
            sample_bad.append(f"{rid}/{vid} rc={p.returncode}")
            continue
        for a in version_manifest(d)["attachments"]:
            if not a.get("ok"):
                sample_bad.append(f"{rid}/{vid}/{a['name']} failed")
                continue
            got = sha256_file(d / a["output"])
            if got != expected[(rid, vid, a["name"])]:
                sample_bad.append(f"{rid}/{vid}/{a['name']} mismatch")
    rp.check("随机 16 个版本(约 64 条记录)导出字节全部一致",
             not sample_bad, ";".join(sample_bad[:5]))

    # 规模下的损坏作用域精度: 损坏一个被约 1000 版本引用的共享 Blob。
    bad = fd / "full-bad.rpack"
    shutil.copyfile(pkg, bad)
    target_ref = None
    p, vj = run_json(["verify", str(pkg)], timeout=1800)
    target_blob = next(b for b in vj["blobs"] if b["sha256"] == pool_hash[0])
    target_ref = target_blob["blob_ref"]
    with open(bad, "r+b") as f:
        f.seek(target_blob["data_offset"] + 4096)
        c = f.read(1)
        f.seek(target_blob["data_offset"] + 4096)
        f.write(bytes([c[0] ^ 0xFF]))
    p, bv = run_json(["verify", str(bad)], timeout=1800)
    expect_refs = sum(1 for n in range(nver) if 0 in shared_assign[n])
    rp.check("规模损坏: 仅 1 个 Blob 受损",
             p.returncode == 2 and bv and bv["damaged_blob_count"] == 1 and
             bv["damaged"][0]["blob_ref"] == target_ref,
             f"rc={p.returncode}")
    rp.check("规模损坏: 受影响记录数与共享引用数精确相等",
             bv and bv["affected_record_count"] == expect_refs,
             f"actual={bv and bv['affected_record_count']} expected={expect_refs}")
    # 找一个不引用该池图的版本, 必须照常导出。
    unaffected = next(n for n in range(nver) if 0 not in shared_assign[n])
    urid, uvid = f"R{unaffected // VER_N:03d}", f"v{unaffected % VER_N:02d}"
    ud = fd / "sample" / "unaffected"
    p, _ = run_json(["export", str(bad), "-r", urid, "-v", uvid, "-o", str(ud)],
                    timeout=600)
    rp.check("规模损坏下无关版本仍可导出", p.returncode == 0, f"{urid}/{uvid}")
    # 受影响版本 R000/v00(其第一张图就是池 0) 必须失败并给出大作用域。
    ad = fd / "sample" / "affected"
    p, aj = run_json(["export", str(bad), "-r", "R000", "-v", "v00", "-o", str(ad)],
                     timeout=600)
    rp.check("规模损坏下受影响版本明确失败(rc=2)且作用域覆盖全部引用",
             p.returncode == 2 and aj and len(aj["affected_scope"]) == expect_refs,
             f"rc={p.returncode} scope={aj and len(aj['affected_scope'])}")
    shutil.rmtree(bad, ignore_errors=True)

    # 释放 2GB 原始引用树(真值哈希已在内存/JSON 证据中)。
    shutil.rmtree(ref, ignore_errors=True)
    rp.metrics["full_elapsed_sec"] = round(time.time() - rp.t0, 1)
    return rp.metrics


# ---------------------------------------------------------------- 报告

def write_markdown(qjson, fjson, env):
    RECORDS.mkdir(exist_ok=True)
    lines = []
    lines.append("# rpack 验收报告（由 scripts/acceptance.py 生成）\n")
    lines.append(f"- 生成时间: {time.strftime('%Y-%m-%d %H:%M:%S')}")
    lines.append(f"- 环境: {env}")
    lines.append(f"- 二进制: `{BIN}`\n")

    def table(q):
        lines.append("## 功能与对抗验收 (`--quick`)\n")
        lines.append("| 检查项 | 结果 | 细节 |")
        lines.append("| --- | --- | --- |")
        for c in q["checks"]:
            detail = c["detail"].replace("|", "\\|").replace("\n", " ")[:160]
            lines.append(f"| {c['name']} | {'✅ PASS' if c['ok'] else '❌ FAIL'} | {detail} |")
        lines.append(f"\n耗时 {q['elapsed_sec']}s，全部通过: **{q['all_ok']}**\n")

    table(qjson)
    if fjson:
        m = fjson.get("metrics") or {}

        def pct(key):
            v = m.get(key)
            return f"{v:.1%}" if isinstance(v, (int, float)) else "未取得"

        def mib(key):
            v = m.get(key)
            return f"{v / MIB:.1f}" if isinstance(v, (int, float)) else "未取得"

        def mib_bytes(key):
            v = m.get(key)
            return f"{v / MIB:.1f} MiB" if isinstance(v, (int, float)) else "未取得"

        lines.append("## 2GiB 规模门禁 (`--full`)\n")
        lines.append("| 指标 | 实测 | 要求 | 结论 |")
        lines.append("| --- | --- | --- | --- |")
        ratio = m.get('package_ratio_vs_logical')
        dup_ratio = m.get('duplicate_content_byte_ratio')
        info_rss = m.get('cli_peak_rss_bytes_info')
        ver_rss = m.get('time_l_rss_verify_bytes')
        exp_rss = m.get('time_l_rss_export_large_bytes')
        rows = [
            ("参考附件逻辑总量", f"{m.get('reference_logical_gib')} GiB "
                          f"({m.get('reference_logical_bytes')} B)", "≈ 2 GiB",
             isinstance(m.get('reference_logical_bytes'), int) and
             abs(m['reference_logical_bytes'] - 2 * GIB) < 10 * MIB),
            ("同内容字节占比", pct('duplicate_content_byte_ratio'), "≈ 80%",
             isinstance(dup_ratio, (int, float)) and 0.75 <= dup_ratio <= 0.85),
            ("生成包大小", f"{m.get('package_mib')} MiB "
                     f"(比例 {ratio})", "≤ 原总量 40%",
             isinstance(ratio, (int, float)) and ratio <= SIZE_RATIO_LIMIT),
            ("去重后物理内容", f"{m.get('distinct_bytes', 0) / MIB:.1f} MiB / "
                       f"{m.get('blob_count')} Blob", "内容寻址只存一份", True),
            ("info 进程峰值 RSS", mib_bytes('cli_peak_rss_bytes_info'),
             "≤ 96 MiB", isinstance(info_rss, int) and info_rss <= MEM_LIMIT),
            ("verify 峰值 RSS(time -l)", mib_bytes('time_l_rss_verify_bytes'),
             "≤ 96 MiB", isinstance(ver_rss, int) and ver_rss <= MEM_LIMIT),
            ("64MiB 大图导出 RSS(time -l)", mib_bytes('time_l_rss_export_large_bytes'),
             "≤ 96 MiB", isinstance(exp_rss, int) and exp_rss <= MEM_LIMIT),
            ("打包耗时", f"{m.get('full_pack_sec')}s", "可接受(慢读写可忍)", True),
            ("大图版本导出耗时", f"{m.get('export_large_version_sec')}s", "流式", True),
        ]
        for name, got, req, ok in rows:
            lines.append(f"| {name} | {got} | {req} | {'✅' if ok else '❌'} |")
        lines.append("")
        lines.append("### 规模阶段检查项\n")
        lines.append("| 检查项 | 结果 | 细节 |")
        lines.append("| --- | --- | --- |")
        for c in fjson["checks"]:
            detail = c["detail"].replace("|", "\\|").replace("\n", " ")[:160]
            lines.append(f"| {c['name']} | {'✅ PASS' if c['ok'] else '❌ FAIL'} | {detail} |")
        lines.append(f"\nFull 耗时 {fjson['elapsed_sec']}s，全部通过: **{fjson['all_ok']}**\n")

    lines.append("## 复现方式\n")
    lines.append("```bash")
    lines.append("make test            # C++ 单元/对抗测试(372 断言)")
    lines.append("make asan            # ASan+UBSan 下跑同一套测试")
    lines.append("python3 scripts/acceptance.py --quick   # 秒级端到端")
    lines.append("python3 scripts/acceptance.py --full    # 2GiB 规模门禁(数分钟)")
    lines.append("```\n")
    (RECORDS / "acceptance-report.md").write_text("\n".join(lines), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--full", action="store_true")
    ap.add_argument("--no-build", action="store_true")
    args = ap.parse_args()
    if not args.full:
        args.quick = True

    WORK.mkdir(parents=True, exist_ok=True)
    RECORDS.mkdir(exist_ok=True)

    if not args.no_build or not BIN.exists():
        print("== 构建 rpack ==", flush=True)
        b = subprocess.run(["make", "-C", str(ROOT), "build/rpack"],
                           capture_output=True, text=True, timeout=600)
        if b.returncode != 0:
            print(b.stdout[-3000:])
            print(b.stderr[-3000:], file=sys.stderr)
            sys.exit(2)

    env = subprocess.run(["clang++", "--version"], capture_output=True, text=True).stdout.splitlines()[0]
    env += f" | python {sys.version.split()[0]} | {os.uname().machine}"

    qrp = Report("quick")
    try:
        phase_quick(qrp)
    except Exception as e:
        qrp.check("quick 阶段未中断", False, repr(e))
    qjson = qrp.write_json()

    fjson = None
    if args.full and qrp.all_ok():
        frp = Report("full")
        try:
            phase_full(frp)
        except Exception as e:
            frp.check("full 阶段未中断", False, repr(e))
            import traceback
            traceback.print_exc()
        fjson = frp.write_json()
    elif args.full:
        print("quick 未全部通过，跳过 full", file=sys.stderr)

    write_markdown(qjson, fjson, env)
    print(f"\n报告已写入 {RECORDS / 'acceptance-report.md'}")
    ok = qjson["all_ok"] and (fjson is None or fjson["all_ok"])
    print("ACCEPTANCE:", "ALL PASS" if ok else "HAS FAILURES")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
