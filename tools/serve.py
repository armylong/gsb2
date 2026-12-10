#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
serve.py —— 本地静态服务器，可按 URL 后缀给资源注入人工延迟，复现慢图/晚到字体。

延迟来源（优先级从高到低）：
  1. 请求自带查询参数 ?_delay=2.5
  2. dist/delays.json 中的后缀映射（build.py 生成）
  3. --default-delay

用法：
  python3 -I tools/serve.py                 # 读取 dist/delays.json
  python3 -I tools/serve.py --port 9000
  python3 -I tools/serve.py --no-delay     # 全部即时返回，做无延迟对照
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".ttf": "font/ttf",
    ".svg": "image/svg+xml",
}


class Handler(BaseHTTPRequestHandler):
    delays: dict[str, float] = {}
    no_delay: bool = False
    request_log: list[dict] = []

    def log_message(self, fmt, *args):  # 静默默认日志，用自己的单行日志
        pass

    def _delay_for(self, path: str, query: dict[str, list[str]]) -> float:
        if self.no_delay:
            return 0.0
        qd = query.get("_delay")
        if qd:
            try:
                return max(0.0, float(qd[0]))
            except ValueError:
                pass
        return float(self.delays.get(path.lstrip("/"), 0.0))

    def do_GET(self):
        parsed = urlparse(self.path)
        rel = parsed.path.lstrip("/")
        query = parse_qs(parsed.query)
        if rel == "" or rel.endswith("/"):
            rel = (rel + "index.html").lstrip("/")

        fs_path = (DIST / rel).resolve()
        if not str(fs_path).startswith(str(DIST.resolve())) or not fs_path.is_file():
            self.send_error(404, f"not found: {rel}")
            return

        delay = self._delay_for(parsed.path, query)
        t_start = time.perf_counter()
        if delay:
            time.sleep(delay)  # 模拟 TTFB：首字节前等待
        body = fs_path.read_bytes()
        t_first = time.perf_counter()

        self.send_response(200)
        self.send_header("Content-Type",
                         CONTENT_TYPES.get(fs_path.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

        rec = {
            "t": round(t_start - self.server.boot_time, 3),
            "path": parsed.path,
            "delay": delay,
            "bytes": len(body),
            "ms": round((time.perf_counter() - t_first) * 1000, 1),
        }
        self.request_log.append(rec)
        print(f"[server] +{rec['t']:6.2f}s delay={delay:4.1f}s "
              f"{rec['ms']:6.1f}ms {rec['bytes']:8d}B  {parsed.path}", flush=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-delay", action="store_true",
                    help="忽略 delays.json，所有资源即时返回")
    args = ap.parse_args()

    if not DIST.exists():
        print("dist/ 不存在，请先运行：python3 tools/build.py", file=sys.stderr)
        return 1

    delay_file = DIST / "delays.json"
    delays = json.loads(delay_file.read_text(encoding="utf-8")) if delay_file.exists() else {}
    Handler.delays = delays
    Handler.no_delay = args.no_delay

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    httpd.boot_time = time.perf_counter()
    print(f"serving {DIST} at http://{args.host}:{args.port}")
    print("延迟配置：")
    for k, v in sorted(delays.items(), key=lambda kv: kv[1]):
        print(f"  {v:4.1f}s  {k}")
    if args.no_delay:
        print("(--no-delay 已启用，以上配置不生效)")
    print("手动入口：")
    print(f"  朴素产物深链  http://{args.host}:{args.port}/naive/#fig-5")
    print(f"  修正产物深链  http://{args.host}:{args.port}/fixed/#fig-5")
    print(f"  外部参数直达  http://{args.host}:{args.port}/fixed/?target=fig-5")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
