#!/usr/bin/env python3
"""End-to-end verification for the astrocheck Go library via its JSON console.

Covers the headline failure modes from the task story:
  * fixed-version keyset paging survives close/reopen with the SAME cursor,
    no miss/duplicate and the same revocation snapshot;
  * overlapping range submissions from two groups carry per-key provenance in
    the durable sign-off receipt;
  * signed batches remain queryable and verifiable after restart;
  * a torn/garbage WAL tail is truncated at the trusted boundary, recovery
    interrupted by a hard exit can be re-run to the same consistent state;
  * a hard exit at a commit milestone leaves a consistent prefix.

Stdlib only. Run with:  python3 -I scripts/verify_scenario.py
Set ASTROCHECK_BIN to reuse an existing binary instead of building.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PASS = 0
FAIL = 0


def check(cond, msg):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  PASS  {msg}")
    else:
        FAIL += 1
        print(f"  FAIL  {msg}")


def build_binary():
    bin_path = os.environ.get("ASTROCHECK_BIN")
    if bin_path and os.path.exists(bin_path):
        return bin_path
    fd, bin_path = tempfile.mkstemp(prefix="astrocheck-bin-")
    os.close(fd)
    proc = subprocess.run(
        ["go", "build", "-o", bin_path, "./cmd/astrocheck"],
        cwd=ROOT, capture_output=True, text=True, timeout=300,
    )
    if proc.returncode != 0:
        print("go build failed:\n", proc.stderr)
        sys.exit(2)
    return bin_path


class Console:
    def __init__(self, bin_path, data_dir, crash_stage=None, fsync=True):
        self.bin = bin_path
        self.data_dir = data_dir
        env = os.environ.copy()
        if crash_stage:
            env["ASTROCHECK_CRASH_STAGE"] = crash_stage
        args = [bin_path] + (["--fsync"] if fsync else [])
        self.p = subprocess.Popen(
            args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, env=env, bufsize=1,
        )

    def call(self, **obj):
        self.p.stdin.write(json.dumps(obj) + "\n")
        self.p.stdin.flush()
        line = self.p.stdout.readline()
        if not line:
            err = self.p.stderr.read() if self.p.stderr else ""
            raise RuntimeError(f"console closed for op {obj.get('op')}: {err}")
        reply = json.loads(line)
        if not reply.get("ok", False):
            raise RuntimeError(f"op {obj.get('op')} failed: {reply.get('error')}")
        return reply

    def close(self):
        try:
            self.call(op="quit")
        except Exception:
            pass
        try:
            self.p.wait(timeout=10)
        except Exception:
            self.p.kill()


def walk_all(c, version, limit=37, scope=None, cursor=None):
    items = []
    while True:
        req = {"op": "page", "version_id": version, "limit": limit}
        if cursor:
            req["cursor"] = cursor
        if scope:
            req["scope"] = scope
        page = c.call(**req)["page"]
        items.extend(page["items"])
        if not page["has_more"]:
            return items
        cursor = page["next_cursor"]


def frames(items):
    return [i["key"]["frame"] for i in items]


def scenario_main_story(bin_path):
    print("\n== Scenario A: review list, night void, overlapping groups, reopen resume ==")
    data_dir = tempfile.mkdtemp(prefix="astro-story-")
    c = Console(bin_path, data_dir)
    try:
        r = c.call(op="open", dir=data_dir, max_versions=20, cache_mb=32)
        check(r["ok"], "open store")

        scope = {"station": "AST", "date": "2026-12-11"}
        c.call(op="add", group="ingest", request_id="seed-120",
               range={"station": "AST", "date": "2026-12-11", "from": 1, "to": 120},
               range_focus={"score": 1.0, "state": "sharp"})
        v1 = c.call(op="version_create")["version"]["id"]
        check(v1 == "V-000001", f"first version {v1} pinned after ingest")

        # Night condensation revokes the middle dozens.
        c.call(op="void_range", group="night", request_id="night-void-41-80",
               range={"station": "AST", "date": "2026-12-11", "from": 41, "to": 80},
               reason="lens condensation")
        # Two day groups submit overlapping ranges: A voids 100..110,
        # B corrects focus on 105..120 (commit order decides per field).
        c.call(op="void_range", group="day-A", request_id="dayA-void-100-110",
               range={"station": "AST", "date": "2026-12-11", "from": 100, "to": 110},
               reason="recheck marker")
        c.call(op="correct_focus", group="day-B", request_id="dayB-corr-105-120",
               range={"station": "AST", "date": "2026-12-11", "from": 105, "to": 120},
               range_focus={"score": 2.0, "state": "corrected"})
        v2 = c.call(op="version_create")["version"]["id"]

        # V1 is the morning snapshot: all 120 still active, paged with a small
        # page size to exercise cursors; capture the first page cursor.
        page1 = c.call(op="page", version_id=v1, limit=37, scope=scope)["page"]
        check(len(page1["items"]) == 37 and frames(page1["items"]) == list(range(1, 38)),
              "V1 first page is frames 1..37")
        mid_cursor = page1["next_cursor"]
        check(bool(mid_cursor), "first page returns a continuation cursor")
        v1_all = walk_all(c, v1, limit=37, scope=scope)
        check(frames(v1_all) == list(range(1, 121)), "V1 full walk = frames 1..120 in order")
        check(all(i["status"] == "active" for i in v1_all), "V1 snapshot keeps every marker active (pre-void)")

        # V2 current default list hides both void ranges: 120 - 40 - 11 = 69.
        v2_active = walk_all(c, v2, limit=50, scope=scope)
        check(len(v2_active) == 69, f"V2 active count {len(v2_active)} want 69")
        check(all(not (41 <= f <= 80 or 100 <= f <= 110) for f in frames(v2_active)),
              "V2 excludes both revoked ranges")

        # Sign the disputed page at V2 with voids included; the receipt must
        # prove which group's effect is live per field.
        so = c.call(op="signoff", reviewer="bai", request_id="so-dispute-1",
                     version_id=v2, start={"station": "AST", "date": "2026-12-11", "frame": 100},
                     limit=21, include_void=True)["signoff"]
        em = {i["key"]["frame"]: i for i in so["items"]}
        check(so["item_count"] == 21, "dispute signoff covers 21 frames")
        ok_overlap = True
        for f in range(105, 111):
            e = em[f]
            if not (e["status"] == "void" and e["status_winner"]["group"] == "day-A"
                    and e["focus_winner"]["group"] == "day-B"):
                ok_overlap = False
                print("    bad evidence at", f, e["status_winner"], e["focus_winner"])
        check(ok_overlap, "frames 105..110: status winner day-A void, focus winner day-B correction")
        check(em[100]["status_winner"]["group"] == "day-A", "frame 100 status provenance day-A")
        check(em[115]["focus_winner"]["group"] == "day-B" and em[115]["status"] == "active",
              "frame 115 active with day-B focus")
        check(set(["day-A", "day-B", "ingest"]).issubset(set(so["groups"])),
              f"signoff groups include all submitters: {so['groups']}")
        ver = c.call(op="signoff_verify", id=so["id"])["verification"]
        check(ver["matches"], f"dispute signoff verifies ({ver.get('reason', '')})")

        # Sign the morning page V1 as well, for post-restart query checks.
        so_v1 = c.call(op="signoff", reviewer="bai", request_id="so-v1-page1",
                       version_id=v1, start={"station": "AST", "date": "2026-12-11", "frame": 1},
                       limit=20)["signoff"]
        c.call(op="position_save", reviewer="bai", version_id=v1, cursor=mid_cursor)

        c.call(op="close")
    finally:
        c.close()

    # Reopen the SAME directory in a fresh process: versions, receipts and the
    # saved cursor must survive; the old cursor continues V1 exactly.
    c2 = Console(bin_path, data_dir)
    try:
        c2.call(op="open", dir=data_dir, max_versions=20)
        versions = c2.call(op="version_list")["versions"]
        ids = {v["id"]: v for v in versions}
        check(v1 in ids and v2 in ids, f"versions survive reopen: {[v['id'] for v in versions]}")
        check(ids[v1]["state"] == "closed" and ids[v1].get("recovered"),
              "recovered version is marked closed/recovered but restorable")

        resumed = c2.call(op="page", cursor=mid_cursor, limit=37)["page"]
        check(frames(resumed["items"]) == list(range(38, 75)),
              f"saved cursor resumes at frame 38 (got {frames(resumed['items'])[:3]}...)")
        rest = walk_all(c2, v1, limit=37, cursor=mid_cursor)
        check(frames(rest) == list(range(38, 121)), "cursor continuation walks frames 38..120 with no gap/dup")
        v1_reopened = walk_all(c2, v1, limit=37, scope=scope)
        check(frames(v1_reopened) == list(range(1, 121))
              and all(i["status"] == "active" for i in v1_reopened),
              "reopened V1 still shows the same pre-void snapshot")

        listed = c2.call(op="signoff_list", reviewer_filter="bai")["signoffs"]
        check({s["id"] for s in listed} >= {so["id"], so_v1["id"]},
              f"signed batches queryable after restart: {[s['id'] for s in listed]}")
        for sid in (so["id"], so_v1["id"]):
            v = c2.call(op="signoff_verify", id=sid)["verification"]
            check(v["matches"], f"signoff {sid} verifies after restart")
        pos = c2.call(op="position_get", reviewer="bai", version_id=v1)
        check(pos["found"] and pos["cursor"] == mid_cursor, "reading position restored")

        # Compaction while versions are held must not break the old cursor.
        c2.call(op="compact")
        after = c2.call(op="page", cursor=mid_cursor, limit=37)["page"]
        check(frames(after["items"]) == list(range(38, 75)), "old cursor still works after compaction")
        c2.call(op="quit")
    finally:
        c2.close()
    shutil.rmtree(data_dir, ignore_errors=True)


def run_crash_process(bin_path, data_dir, stage, stdin_script, expect_rc=99):
    env = os.environ.copy()
    if stage:
        env["ASTROCHECK_CRASH_STAGE"] = stage
    proc = subprocess.run(
        [bin_path, "--fsync"], input=stdin_script, text=True,
        capture_output=True, env=env, timeout=120,
    )
    ok = proc.returncode == expect_rc
    return ok, proc.returncode, proc.stderr


def scenario_crash_recovery(bin_path):
    print("\n== Scenario B: torn tail, interrupted recovery, hard exit ==")
    data_dir = tempfile.mkdtemp(prefix="astro-crash-")
    c = Console(bin_path, data_dir)
    try:
        c.call(op="open", dir=data_dir)
        c.call(op="add", group="ingest", request_id="seed-60",
               range={"station": "AST", "date": "2026-12-11", "from": 1, "to": 60})
        c.call(op="quit")
    finally:
        c.close()

    wal = os.path.join(data_dir, "data.wal")
    size_before = os.path.getsize(wal)
    # Append a garbage partial frame: power-loss style torn tail.
    with open(wal, "ab") as f:
        f.write(b"\x00\x01\x02torn-tail-garbage" * 4)
    check(os.path.getsize(wal) > size_before, "torn bytes appended to data.wal")

    # First reopen runs recovery (truncates the torn suffix) and is then hard
    # killed at the recovery milestone: recovery did its repair work already.
    script = json.dumps({"op": "open", "dir": data_dir}) + "\n"
    ok, rc, err = run_crash_process(bin_path, data_dir, "recovery-replayed", script)
    check(ok, f"recovery-phase crash exits 99 (rc={rc})")
    check("crash injection" in err, "crash hook reported injection on stderr")

    # Second recovery must converge to the same trusted prefix.
    c2 = Console(bin_path, data_dir)
    try:
        r = c2.call(op="open", dir=data_dir)
        rep = r["recovery"]
        db = rep.get("data_boundaries", [])
        # The torn suffix was repaired by the crashed first recovery (which
        # reached the recovery milestone after truncation); this second open
        # sees a clean trusted prefix at data seq >= 1.
        check(bool(db) and rep.get("trusted_data_seq", 0) >= 1,
              f"second recovery opens the trusted prefix: trusted_seq={rep.get('trusted_data_seq')} boundary={db}")
        v = c2.call(op="version_create")["version"]["id"]
        items = walk_all(c2, v, limit=30, scope={"station": "AST", "date": "2026-12-11"})
        check(frames(items) == list(range(1, 61)), "trusted 60-frame prefix intact after double recovery")
        c2.call(op="void_range", group="night", request_id="after-recovery-void",
                range={"station": "AST", "date": "2026-12-11", "from": 10, "to": 20}, reason="recovered")
        v2 = c2.call(op="version_create")["version"]["id"]
        voided = 0
        for f in range(10, 21):
            fr = c2.call(op="get", version_id=v2,
                         key={"station": "AST", "date": "2026-12-11", "frame": f})["frame"]
            if fr["status"] == "void":
                voided += 1
        check(voided == 11, f"writes after interrupted recovery apply atomically ({voided}/11 voided)")
        c2.call(op="quit")
    finally:
        c2.close()
    shutil.rmtree(data_dir, ignore_errors=True)

    # Hard exit at the data-frame milestone of a void commit: the complete
    # frame either commits as a whole or is absent; reopen stays consistent.
    data_dir2 = tempfile.mkdtemp(prefix="astro-stage-")
    c = Console(bin_path, data_dir2)
    try:
        c.call(op="open", dir=data_dir2)
        c.call(op="add", group="ingest", request_id="seed-20",
               range={"station": "AST", "date": "2026-12-11", "from": 1, "to": 20})
        c.call(op="quit")
    finally:
        c.close()
    script = (
        json.dumps({"op": "open", "dir": data_dir2}) + "\n"
        + json.dumps({"op": "void_range", "group": "night", "request_id": "stage-void",
                      "range": {"station": "AST", "date": "2026-12-11", "from": 5, "to": 15},
                      "reason": "stage"}) + "\n"
    )
    ok, rc, _ = run_crash_process(bin_path, data_dir2, "data-frame-written", script)
    check(ok, f"commit-stage hard exit returns 99 (rc={rc})")
    c3 = Console(bin_path, data_dir2)
    try:
        c3.call(op="open", dir=data_dir2)
        v = c3.call(op="version_create")["version"]["id"]
        states = []
        for f in range(5, 16):
            fr = c3.call(op="get", version_id=v,
                         key={"station": "AST", "date": "2026-12-11", "frame": f})["frame"]
            states.append(fr["status"])
        check(all(s == "void" for s in states) or all(s == "active" for s in states),
              f"crash-target range is uniform (no half void): {set(states)}")
        c3.call(op="quit")
    finally:
        c3.close()
    shutil.rmtree(data_dir2, ignore_errors=True)


def main():
    bin_path = build_binary()
    print(f"using binary: {bin_path}")
    scenario_main_story(bin_path)
    scenario_crash_recovery(bin_path)
    print(f"\n==== verify_scenario: {PASS} passed, {FAIL} failed ====")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
