#!/usr/bin/env python3
"""Zero-dependency test runner (pytest is unavailable in PEP-668 environments).

Injects a tiny ``pytest`` compatibility shim, then discovers ``test_*``
functions (with fixtures, parametrize and skipif) under ``tests/``.  The same
test modules run unchanged under real pytest when it is installed.
"""
from __future__ import annotations

import importlib.util
import inspect
import sys
import traceback
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


class _Mark:
    def __init__(self, *conditions, reason=""):
        self.conditions = conditions
        self.reason = reason

    def __call__(self, func):
        func._fbpe_skipif = self
        return func

    @property
    def skipped(self):
        return any(self.conditions)


class _Marks:
    skipif = staticmethod(lambda cond, reason="": _Mark(cond, reason=reason))


class _FixtureMarker:
    def __init__(self, scope="function"):
        self.scope = scope

    def __call__(self, func):
        func._fbpe_fixture = True
        func._fbpe_scope = self.scope
        return func


class _Param:
    def __init__(self, values):
        self.values = values

    def __call__(self, func):
        func._fbpe_params = self.values
        return func


class _Raises:
    def __init__(self, exc_type):
        self.exc_type = exc_type

    def __enter__(self):
        return self

    def __exit__(self, etype, _evalue, _tb):
        if etype is None:
            raise AssertionError(f"{self.exc_type.__name__} not raised")
        return issubclass(etype, self.exc_type)


_shim = types.ModuleType("pytest")
_shim.mark = _Marks()
_shim.fixture = staticmethod(lambda scope="function": _FixtureMarker(scope))
_shim.mark.parametrize = staticmethod(lambda _name, values: _Param(values))
_shim.mark.skipif = _Marks.skipif
_shim.raises = _Raises
sys.modules["pytest"] = _shim


def load_module(path: Path):
    name = "fbpe_test_" + path.stem
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    tests_dir = ROOT / "tests"
    passed = failed = skipped = 0
    failures: list[str] = []

    for path in sorted(tests_dir.glob("test_*.py")):
        mod = load_module(path)
        module_skip = getattr(mod, "pytestmark", None)
        module_skipped = (
            module_skip is not None
            and getattr(module_skip, "skipped", False)
        )
        fixtures = {
            name: obj for name, obj in vars(mod).items()
            if callable(obj) and getattr(obj, "_fbpe_fixture", False)
        }
        module_cache: dict = {}

        def get_fixture(fname):
            fx = fixtures[fname]
            if getattr(fx, "_fbpe_scope", "function") == "module":
                if fname not in module_cache:
                    module_cache[fname] = fx()
                return module_cache[fname]
            return fx()

        for name, obj in sorted(vars(mod).items()):
            if not name.startswith("test_") or not callable(obj):
                continue
            mark = getattr(obj, "_fbpe_skipif", None)
            if module_skipped or (mark is not None and mark.skipped):
                skipped += 1
                continue
            params = getattr(obj, "_fbpe_params", None)
            cases = [(p,) for p in params] if params is not None else [()]
            sig = inspect.signature(obj)
            fargs = [p for p in sig.parameters if p in fixtures]
            for case in cases:
                label = f"{path.name}::{name}" + (
                    f"[{case[0]!r}]" if params is not None else "")
                try:
                    kwargs = {p: get_fixture(p) for p in fargs}
                    obj(*case, **kwargs)
                    passed += 1
                except Exception:  # noqa: BLE001
                    failed += 1
                    failures.append(label + "\n" + traceback.format_exc())

    print(f"\n{passed} passed, {failed} failed, {skipped} skipped")
    for block in failures:
        print("\n" + "=" * 70 + "\nFAIL: " + block)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
