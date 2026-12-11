"""On-demand compilation of the C++ core.

``pip install .`` (or ``python -m build``) produces the extension ahead of
time.  When the extension has not been built yet, importing the package falls
back to this module, which compiles ``src/windowstats.cpp`` with the system
C++ compiler into a cache directory next to the sources.  The build is
serialised through a lock file so that concurrent first imports cannot clash.
"""

from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_SRC = _HERE / "src" / "windowstats.cpp"


def _extension_suffix() -> str:
    return sysconfig.get_config_var("EXT_SUFFIX") or ".so"


def _compiler() -> str:
    return os.environ.get("CXX") or sysconfig.get_config_var("CXX") or "c++"


def _include_flags() -> list[str]:
    flags = []
    include = sysconfig.get_paths().get("include")
    if include:
        flags.append(f"-I{include}")
    # macOS framework builds keep Python.h only in the framework include dir.
    platinclude = sysconfig.get_paths().get("platinclude")
    if platinclude and platinclude != include:
        flags.append(f"-I{platinclude}")
    return flags


def _build_command(output: Path) -> list[str]:
    cmd = [
        _compiler(),
        "-O3",
        "-std=c++17",
        "-fPIC",
        "-shared",
        "-fvisibility=hidden",
        "-DNDEBUG",
        # Keep IEEE evaluation identical to numpy: no fused multiply-add.
        "-ffp-contract=off",
        "-fno-fast-math",
        *_include_flags(),
        str(_SRC),
        "-o",
        str(output),
    ]
    if sys.platform == "darwin":
        # The extension only uses CPython's own symbols; leave them unresolved
        # at link time instead of linking a specific libpython.
        cmd.extend(["-undefined", "dynamic_lookup"])
    return cmd


def build_extension(force: bool = False):
    """Compile the core (if needed) and return the imported module."""
    suffix = _extension_suffix()
    target = _HERE / f"_core{suffix}"
    target.parent.mkdir(parents=True, exist_ok=True)
    tmpdir = Path(tempfile.mkdtemp(prefix="windowstats-build-"))
    tmp_target = tmpdir / target.name

    lock_path = _HERE / ".build.lock"
    try:
        import fcntl

        lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o644)
    except (ImportError, OSError):
        lock_fd = None
        fcntl = None

    try:
        if lock_fd is not None:
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
        stale = (
            force
            or not target.exists()
            or target.stat().st_mtime < _SRC.stat().st_mtime
        )
        if stale:
            cmd = _build_command(tmp_target)
            proc = subprocess.run(
                cmd, capture_output=True, text=True, cwd=str(_HERE)
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    "failed to build the windowstats C++ core\n"
                    f"command: {' '.join(cmd)}\n"
                    f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
                )
            os.replace(tmp_target, target)
    finally:
        if lock_fd is not None:
            import fcntl

            fcntl.flock(lock_fd, fcntl.LOCK_UN)
            os.close(lock_fd)
        try:
            tmp_target.unlink(missing_ok=True)
            tmpdir.rmdir()
        except OSError:
            pass

    spec = importlib.util.spec_from_file_location("windowstats._core", target)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module
