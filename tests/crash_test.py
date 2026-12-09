#!/usr/bin/env python3
"""End-to-end crash / handoff / fault-injection harness for TxnLog.

For every scenario:
  1. start build/crash_driver `run` with 8 worker threads + periodic online
     checkpoint/archival, writing an acknowledged-event oracle;
  2. SIGKILL the driver at an arbitrary point (process sudden death);
  3. inject a specific on-disk fault (torn tail / garbage / bit rot across
     segments / duplicate archive copy / handoff leftovers / prune handoff);
  4. run `crash_driver verify` (this is the restart + recovery path) and
     assert VERIFY_RESULT OK;
  5. resume the workload for a short clean window and verify again.

All scenario data lives under a fresh temp dir and is removed on success.
Run: python3 tests/crash_test.py
"""

import os
import pathlib
import random
import shutil
import signal
import subprocess
import sys
import tempfile
import time

REPO = pathlib.Path(__file__).resolve().parent.parent
DRIVER = REPO / "build" / "crash_driver"

PASS = 0
FAIL = 0


def log(msg):
    print(f"[crash-test] {msg}", flush=True)


def run(cmd, timeout=180, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, **kw)


def build_driver():
    if not DRIVER.exists():
        log("building crash_driver via make ...")
        r = run(["make", "-C", str(REPO), "build/crash_driver"], timeout=300)
        if r.returncode != 0:
            print(r.stdout)
            print(r.stderr)
            raise SystemExit("build failed")


def start_run(work: pathlib.Path, root: pathlib.Path, oracle: pathlib.Path,
              extra, log_name: str):
    logf = open(work / log_name, "wb")
    cmd = [str(DRIVER), "run", str(root),
           "--threads", "8", "--seed", "7",
           "--payload-max", "200", "--oracle", str(oracle)] + extra
    p = subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT,
                         cwd=str(REPO))
    return p, logf


def kill9(p, logf):
    if p.poll() is None:
        p.kill()
        try:
            p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
    try:
        logf.close()
    except Exception:
        pass


def verify(root: pathlib.Path, oracle: pathlib.Path, work: pathlib.Path, tag: str):
    r = run([str(DRIVER), "verify", str(root), "--oracle", str(oracle)], timeout=180)
    out = r.stdout + r.stderr
    (work / f"verify-{tag}.log").write_text(out)
    ok = r.returncode == 0 and "VERIFY_RESULT OK" in out
    rec = [ln for ln in out.splitlines() if ln.startswith("RECOVERY")]
    state = [ln for ln in out.splitlines() if ln.startswith("STATE")]
    oracle_line = [ln for ln in out.splitlines() if ln.startswith("ORACLE")]
    for ln in rec + state + oracle_line:
        print("    " + ln)
    if not ok:
        print("    ---- verify output ----")
        print(out[-4000:])
        return False
    return True


def candidate_logs(root: pathlib.Path):
    files = []
    for sub in ("segments", "archive"):
        d = root / sub
        if d.is_dir():
            for f in d.glob("*.log"):
                if f.is_file():
                    files.append(f)
    return sorted(files)


def latest_segment(root: pathlib.Path):
    segs = list((root / "segments").glob("seg-*.log")) if (root / "segments").is_dir() else []
    if not segs:
        return None
    return sorted(segs)[-1]


# ----------------------------------------------------------------- faults
def fault_torn_tail(root, rng):
    seg = latest_segment(root)
    if seg is None:
        return False
    size = seg.stat().st_size
    cut = max(0, size - rng.randint(1, 512))
    with open(seg, "r+b") as f:
        f.truncate(cut)
    return True


def fault_garbage_tail(root, rng):
    seg = latest_segment(root)
    if seg is None:
        return False
    with open(seg, "ab") as f:
        f.write(bytes(rng.randrange(256) for _ in range(rng.randint(32, 200))))
        f.flush()
        os.fsync(f.fileno())
    return True


def fault_bit_rot_cross_segment(root, rng):
    files = candidate_logs(root)
    if len(files) < 2:
        # Force rotation by nothing we can do here; caller uses small segments.
        return False
    victim = files[len(files) // 2]
    size = victim.stat().st_size
    if size < 400:
        victim = files[max(0, len(files) // 2 - 1)]
        size = victim.stat().st_size
    off = rng.randint(120, max(121, min(300, size - 40)))
    with open(victim, "r+b") as f:
        f.seek(off)
        b = f.read(1)
        f.seek(off)
        f.write(bytes([b[0] ^ 0xFF]))
        f.flush()
        os.fsync(f.fileno())
    print(f"    injected bit-rot into {victim.relative_to(root)} @ {off}")
    return True


def fault_duplicate_handoff(root, rng):
    seg = latest_segment(root)
    if seg is None:
        return False
    arc = root / "archive"
    arc.mkdir(exist_ok=True)
    # Copy the active segment into archive/ under an arc-* name: the same
    # sequence range now exists in two locations (interrupted copy handoff).
    dst = arc / f"arc-dup-{rng.randrange(1 << 30):010d}.log"
    shutil.copyfile(seg, dst)
    # Also leave a stale temp file from a crashed atomic rename.
    (root / "manifest.bin.tmp").write_bytes(b"partial-manifest")
    (root / "segments" / "seg-stale.log.tmp").write_bytes(b"x" * 64)
    return True


def fault_prune_handoff(root, rng):
    # Simulate a mixed old/new archive handoff: a stale .tmp snapshot and a
    # duplicate archive copy plus a stray temp in snapshots/.
    snap = root / "snapshots"
    snap.mkdir(exist_ok=True)
    tmps = list(snap.glob("snap-*.snap"))
    if tmps:
        (snap / (tmps[-1].name + ".tmp")).write_bytes(b"half-snapshot")
    for tmp in root.glob("*.tmp"):
        tmp.write_bytes(b"junk")
    seg = latest_segment(root)
    if seg is not None and (root / "archive").is_dir():
        dst = root / "archive" / f"arc-handoff-{rng.randrange(1 << 30):010d}.log"
        shutil.copyfile(seg, dst)
    return True


SCENARIOS = [
    ("clean-kill", [], None, 1.6),
    ("torn-tail", ["--segment-mb", "1"], fault_torn_tail, 2.0),
    ("garbage-tail", ["--segment-mb", "1"], fault_garbage_tail, 2.0),
    ("bitrot-cross-segment", ["--segment-mb", "1", "--archive"],
     fault_bit_rot_cross_segment, 2.5),
    ("duplicate-handoff", ["--archive"], fault_duplicate_handoff, 2.0),
    ("prune-handoff", ["--archive", "--prune", "--checkpoint-ms", "200",
                       "--segment-mb", "1"], fault_prune_handoff, 2.5),
]


def run_scenario(name, extra, fault, kill_delay):
    global PASS, FAIL
    log(f"=== scenario: {name} ===")
    work = pathlib.Path(tempfile.mkdtemp(prefix=f"txn-crash-{name}-"))
    root = work / "data"
    oracle = work / "oracle-crash.acks"
    # Separate ledger for the post-recovery resume epoch: a destructive fault
    # (e.g. truncating an already-durable tail) can make recovery reuse the
    # legal-point sequence, so sequence order is only meaningful within one
    # driver run's oracle file. The crash oracle is verified right after kill.
    oracle_resume = work / "oracle-resume.acks"
    rng = random.Random(1234 + hash(name) % 100000)
    p = None
    logf = None
    try:
        run_extra = ["--archive", "--checkpoint-ms", "250"]
        # Scenario-provided extra overrides/extends; avoid duplicating --archive
        run_extra = extra if extra else run_extra
        p, logf = start_run(work, root, oracle, run_extra, f"driver-{name}.log")
        time.sleep(kill_delay + rng.random() * 0.8)
        early_rc = p.poll()
        if early_rc is not None:
            try:
                logf.close()
            except Exception:
                pass
            log(f"initial driver exited early rc={early_rc}; driver log:")
            print((work / f"driver-{name}.log").read_text(errors="replace")[-4000:])
            if os.environ.get("TXN_CRASH_KEEP"):
                log(f"kept workdir: {work}")
                return False
            shutil.rmtree(work, ignore_errors=True)
            FAIL += 1
            return False
        kill9(p, logf)
        p = None
        logf = None

        if fault is not None:
            try:
                injected = fault(root, rng)
                log(f"fault injected: {injected}")
            except Exception as e:
                log(f"fault injection error: {e}")

        if not verify(root, oracle, work, name + "-after-crash"):
            FAIL += 1
            return False

        # Restart and run a bounded clean workload (the "reboot + resume").
        p2, logf2 = start_run(work, root, oracle_resume,
                              ["--duration-ms", "1500", "--threads", "8",
                               "--seed", "11", "--payload-max", "200",
                               "--archive", "--checkpoint-ms", "250"],
                              f"resume-{name}.log")
        try:
            rc = p2.wait(timeout=60)
        except subprocess.TimeoutExpired:
            p2.kill()
            rc = -9
        logf2.close()
        if rc != 0:
            log(f"resume driver exited rc={rc}")
            print((work / f"resume-{name}.log").read_text(errors="replace")[-3000:])
            FAIL += 1
            return False

        if not verify(root, oracle_resume, work, name + "-after-resume"):
            FAIL += 1
            return False

        PASS += 1
        log(f"scenario {name}: PASS")
        return True
    except Exception as e:
        log(f"scenario {name} HARNESS ERROR: {e}")
        import traceback
        traceback.print_exc()
        FAIL += 1
        return False
    finally:
        if p is not None and p.poll() is None:
            kill9(p, logf)
        elif logf is not None:
            try:
                logf.close()
            except Exception:
                pass
        if not os.environ.get("TXN_CRASH_KEEP"):
            shutil.rmtree(work, ignore_errors=True)
        else:
            log(f"kept workdir: {work}")


def main():
    if not DRIVER.exists():
        build_driver()
    only = sys.argv[1:] if len(sys.argv) > 1 else None
    results = []
    for name, extra, fault, delay in SCENARIOS:
        if only and name not in only:
            continue
        results.append((name, run_scenario(name, extra, fault, delay)))
    log("----------------------------------------")
    for name, ok in results:
        log(f"  {name:24s} {'PASS' if ok else 'FAIL'}")
    log(f"crash harness: {PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
