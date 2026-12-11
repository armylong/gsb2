"""Minimal test runner so the suite runs without pytest installed."""

import sys, traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import tests.test_windowstats as t


def main():
    failures = 0
    total = 0
    for name in sorted(dir(t)):
        if not name.startswith("test_"):
            continue
        fn = getattr(t, name)
        cases = [((), {})]
        marks = getattr(fn, "pytestmark", [])
        params = None
        for m in marks:
            if m.name == "parametrize":
                params = m.args
        if params is not None:
            argname, values = params
            cases = [((v,), {}) for v in values]
        for args, kwargs in cases:
            total += 1
            label = name + (f"[{args[0]}]" if args else "")
            try:
                fn(*args)
            except Exception:
                failures += 1
                print(f"FAIL {label}")
                traceback.print_exc()
            else:
                print(f"ok   {label}")
    print(f"\n{total - failures}/{total} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
