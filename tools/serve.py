#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
地质剖面浏览器的本地静态服务器（仅标准库）。

  python3 tools/serve.py --port 8765
  python3 tools/serve.py --port 8766 --fail z04-r1c1,z05-r0c0

特性：
  - 以 web/ 为根目录提供静态资源；
  - 对 /assets/tiles/*.png 按 tile id 的 MD5 施加确定性延迟（默认 140–400ms），
    让两个版本在完全相同的网络条件下接受对比；
  - --fail 列表中的图块在延迟后返回 500，用于验证“细图取不到时用缩略继续找路”；
  - 所有响应 no-store，避免浏览器 HTTP 缓存掩盖应用层缓存行为；
  - HTTP/1.1 + 线程模型，支持并发在途与客户端中途取消。
"""
from __future__ import annotations

import argparse
import functools
import hashlib
import sys
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"


def tile_delay_ms(tile_id: str, base: int, span: int) -> int:
    h = int(hashlib.md5(tile_id.encode("utf-8")).hexdigest(), 16)
    return base + h % span


class GeoHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "GeoBench/1.0"

    fail_tiles: set[str] = set()
    latency_base = 140
    latency_span = 260

    def log_message(self, fmt, *args):
        sys.stderr.write(f"[{self.log_date_time_string()}] {fmt % args}\n")
        sys.stderr.flush()

    def _tile_id_from_path(self) -> str | None:
        p = self.path.split("?", 1)[0]
        if p.startswith("/assets/tiles/") and p.endswith(".png"):
            return Path(p).stem
        return None

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Geo-Server", "1")
        super().end_headers()

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/__health":
            body = b"ok\n"
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        tile_id = self._tile_id_from_path()
        if tile_id is not None:
            delay = tile_delay_ms(tile_id, self.latency_base, self.latency_span)
            # 分片睡眠，便于进程退出；客户端取消时后续写入会抛异常并被吞掉
            slept = 0
            while slept < delay:
                chunk = min(20, delay - slept)
                time.sleep(chunk / 1000.0)
                slept += chunk
            if tile_id in self.fail_tiles:
                payload = b'{"error":"injected tile failure","tile":"' + tile_id.encode() + b'"}'
                try:
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    self.log_message("FAIL %s -> 500 (%.0fms)", tile_id, delay)
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                return
            self.log_message("TILE %s delay=%dms", tile_id, delay)

        try:
            super().do_GET()
        except (BrokenPipeError, ConnectionResetError, OSError):
            # 客户端在延迟/传输中途取消（智能版 AbortController 的常态）
            pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--directory", default=str(WEB))
    ap.add_argument("--latency-base", type=int, default=140)
    ap.add_argument("--latency-span", type=int, default=260)
    ap.add_argument("--fail", default="", help="逗号分隔的故障图块 id，如 z04-r1c1,z05-r0c0")
    args = ap.parse_args()

    GeoHandler.fail_tiles = {x.strip() for x in args.fail.split(",") if x.strip()}
    GeoHandler.latency_base = args.latency_base
    GeoHandler.latency_span = args.latency_span

    handler = functools.partial(GeoHandler, directory=args.directory)
    httpd = ThreadingHTTPServer((args.host, args.port), handler)
    actual_port = httpd.server_address[1]
    print(f"LISTEN http://{args.host}:{actual_port}/  root={args.directory}", flush=True)
    print(f"latency={args.latency_base}-{args.latency_base + args.latency_span}ms "
          f"fail={sorted(GeoHandler.fail_tiles) or '[]'}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
