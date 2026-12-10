"""测试共享的相对误差断言助手（unittest 没有 rel 关键字）。"""

from __future__ import annotations


def assert_close(tc, a, b, rel: float = 1e-9, abs_tol: float = 0.0,
                 msg: str = "") -> None:
    if a is None or b is None:
        tc.assertIsNone(a)
        tc.assertIsNone(b)
        return
    a = float(a)
    b = float(b)
    tol = abs_tol + rel * max(abs(a), abs(b))
    tc.assertLessEqual(abs(a - b), tol,
                       f"{a!r} 与 {b!r} 偏差 {abs(a - b):.3g} 超过容差 {tol:.3g} {msg}")
