#!/usr/bin/env python3
"""本地启动校版台服务。

用法: python3 run.py [--port 8123]
即使在 python -I(隔离模式)下也能找到用户 site-packages 里的 Pillow。
"""
import os
import sys
import sysconfig


def _ensure_user_site():
    # python -I 会忽略用户 site-packages, 这里显式补回(若存在)
    try:
        import PIL  # noqa: F401
        return
    except ImportError:
        pass
    candidates = [
        os.path.expanduser(
            f"~/Library/Python/{sys.version_info.major}.{sys.version_info.minor}/lib/python/site-packages"
        ),
        sysconfig.get_path("purelib"),
    ]
    for c in candidates:
        if c and os.path.isdir(c) and c not in sys.path:
            sys.path.append(c)


_ensure_user_site()

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from server.app import make_server  # noqa: E402


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8123)
    args = ap.parse_args()
    srv = make_server(args.port)
    print(f"校版台已启动: http://127.0.0.1:{args.port}/")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        srv.shutdown()


if __name__ == "__main__":
    main()
