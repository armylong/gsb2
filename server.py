#!/usr/bin/env python3
"""
server.py —— bfcache 后退实验的本地服务器（仅用 Python 标准库）

职责：
  1. 以静态文件方式提供 site/ 下的词典页、版式说明页、记录查看器与脚本；
  2. 把每个 HTTP 请求追加写入 <log-dir>/requests.jsonl（请求头 + 状态 + 响应缓存头）；
  3. 接收页面 recorder.js 上报的事件，追加写入 <log-dir>/events.jsonl；
  4. 提供 /api/visits、/api/requests、/api/health 供 logs.html 与实验脚本读取。

缓存模式：
  --mode restore   默认。HTML 发 Cache-Control: no-cache（重载会条件再验证），
                   静态资源 max-age=3600 并支持 ETag/304；页面本身可被 bfcache 恢复。
  --mode no-store  所有响应发 Cache-Control: no-store，配合禁用 bfcache 的 Chrome
                   复现“后退只能全量重载”，且后退文档请求一定到达服务器。

用法：
  python3 server.py                         # http://127.0.0.1:8123
  python3 server.py --port 8124 --mode no-store --log-dir run/lab/reload
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parent
DEFAULT_SITE = REPO_ROOT / "site"

MIME = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}

LOG_LOCK = threading.Lock()


def now_iso() -> str:
    return datetime.now().isoformat(timespec="milliseconds")


def append_jsonl(path: Path, record: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
    with LOG_LOCK:
        with path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
            f.flush()
            os.fsync(f.fileno())


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return out


class LabHandler(BaseHTTPRequestHandler):
    server_version = "BfcacheLab/1.0"
    protocol_version = "HTTP/1.1"

    # 由 main() 注入
    site_root: Path = DEFAULT_SITE
    log_dir: Path = REPO_ROOT / "run" / "lab-manual"
    mode: str = "restore"

    def log_message(self, fmt: str, *args) -> None:  # 安静一点：明细进 jsonl
        sys.stderr.write("[server] %s - %s\n" % (self.address_string(), fmt % args))

    # ---------- 公共响应 ----------
    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "content-type")
        self.send_header("Access-Control-Max-Age", "86400")

    def _send_json(self, obj: dict, status: int = 200, extra_headers: dict | None = None) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_bytes(self, body: bytes, content_type: str, status: int = 200,
                     cache_control: str | None = None, etag: str | None = None,
                     extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if cache_control:
            self.send_header("Cache-Control", cache_control)
        if etag:
            self.send_header("ETag", etag)
        self._cors()
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    # ---------- 请求日志 ----------
    def _request_meta(self) -> dict:
        h = self.headers
        return {
            "referer": h.get("Referer", ""),
            "userAgent": h.get("User-Agent", ""),
            "secFetchDest": h.get("Sec-Fetch-Dest", ""),
            "secFetchMode": h.get("Sec-Fetch-Mode", ""),
            "secFetchSite": h.get("Sec-Fetch-Site", ""),
            "cacheControlReq": h.get("Cache-Control", ""),
            "ifNoneMatch": h.get("If-None-Match", ""),
            "ifModifiedSince": h.get("If-Modified-Since", ""),
            "contentTypeReq": h.get("Content-Type", ""),
        }

    def _log_request(self, status: int, resp_headers: dict, started: float, note: str = "") -> None:
        parsed = urlparse(self.path)
        rec = {
            "recvEpoch": round(time.time() * 1000),
            "iso": now_iso(),
            "method": self.command,
            "path": parsed.path,
            "query": parsed.query,
            "status": status,
            "durationMs": round((time.time() - started) * 1000, 2),
            "mode": self.mode,
            "note": note,
            "req": self._request_meta(),
            "resp": resp_headers,
        }
        try:
            append_jsonl(self.log_dir / "requests.jsonl", rec)
        except Exception as e:  # 日志失败不应影响服务
            sys.stderr.write(f"[server] request log failed: {e}\n")

    # ---------- 路由 ----------
    def do_OPTIONS(self) -> None:
        started = time.time()
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()
        self._log_request(204, {}, started, "cors-preflight")

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        started = time.time()
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self._send_json({"ok": True, "mode": self.mode, "port": self.server.server_address[1],
                             "pid": os.getpid(), "time": now_iso()})
            self._log_request(200, {"contentType": "application/json"}, started)
            return

        if path == "/api/visits":
            events = read_jsonl(self.log_dir / "events.jsonl")
            self._send_json({"ok": True, "mode": self.mode, "count": len(events), "events": events})
            self._log_request(200, {"contentType": "application/json"}, started)
            return

        if path == "/api/requests":
            reqs = read_jsonl(self.log_dir / "requests.jsonl")
            self._send_json({"ok": True, "count": len(reqs), "requests": reqs})
            self._log_request(200, {"contentType": "application/json"}, started)
            return

        if path == "/favicon.ico":
            self._send_bytes(b"", "image/x-icon", status=204, cache_control="no-store")
            self._log_request(204, {"cacheControl": "no-store"}, started, "favicon")
            return

        self._serve_static(path, started)

    def do_POST(self) -> None:
        started = time.time()
        parsed = urlparse(self.path)
        if parsed.path != "/api/events":
            self._send_json({"ok": False, "error": "not found"}, status=404)
            self._log_request(404, {}, started)
            return

        try:
            length = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > 8 * 1024 * 1024:
            self._send_json({"ok": False, "error": "bad content length"}, status=400)
            self._log_request(400, {}, started)
            return

        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as e:
            self._send_json({"ok": False, "error": f"bad json: {e}"}, status=400)
            self._log_request(400, {}, started, "bad-json")
            return

        events = payload.get("events") if isinstance(payload, dict) else payload
        if not isinstance(events, list):
            events = [payload]
        stamp = {"recvEpoch": round(time.time() * 1000), "recvIso": now_iso(), "serverMode": self.mode}
        n = 0
        for ev in events:
            if not isinstance(ev, dict):
                continue
            record = dict(stamp)
            record.update(ev)
            append_jsonl(self.log_dir / "events.jsonl", record)
            n += 1

        self._send_json({"ok": True, "received": n})
        self._log_request(200, {"contentType": "application/json"}, started, f"events+={n}")

    # ---------- 静态文件 ----------
    def _resolve_site_file(self, url_path: str) -> Path | None:
        rel = url_path.lstrip("/")
        if not rel:
            rel = "index.html"
        # 去掉查询串后 urlparse 已处理；拒绝任何绝对/盘符路径
        candidate = (self.site_root / rel).resolve()
        try:
            candidate.is_relative_to(self.site_root.resolve())
        except AttributeError:  # 极旧 Python
            if str(candidate) != str(self.site_root.resolve()) and not str(candidate).startswith(str(self.site_root.resolve()) + os.sep):
                return None
        if candidate.is_dir():
            candidate = candidate / "index.html"
        return candidate

    def _serve_static(self, url_path: str, started: float) -> None:
        file_path = self._resolve_site_file(url_path)
        if file_path is None or not file_path.is_file():
            body = ("404 Not Found: %s\n" % url_path).encode("utf-8")
            self._send_bytes(body, "text/plain; charset=utf-8", status=404, cache_control="no-store")
            self._log_request(404, {"cacheControl": "no-store"}, started, "not-found")
            return

        try:
            data = file_path.read_bytes()
            st = file_path.stat()
        except OSError as e:
            body = ("500 read error: %s\n" % e).encode("utf-8")
            self._send_bytes(body, "text/plain; charset=utf-8", status=500)
            self._log_request(500, {}, started, f"read-error:{e}")
            return

        ext = file_path.suffix.lower()
        ctype = MIME.get(ext, "application/octet-stream")
        etag = '"%x-%x"' % (int(st.st_mtime_ns), st.st_size)

        # 缓存策略
        if self.mode == "no-store":
            cache_control = "no-store"
        elif ext in (".html", ".htm"):
            # HTML 每次都条件再验证：普通重载会留下 304 / 200 记录；bfcache 后退根本不发请求
            cache_control = "no-cache"
        else:
            cache_control = "max-age=3600"

        inm = self.headers.get("If-None-Match", "")
        if inm and inm == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()
            self._log_request(304, {"cacheControl": cache_control, "etag": etag}, started, "not-modified")
            return

        self._send_bytes(data, ctype, status=200, cache_control=cache_control, etag=etag)
        self._log_request(200, {"cacheControl": cache_control, "etag": etag,
                                "contentType": ctype, "contentLength": str(len(data))}, started)


def main() -> int:
    ap = argparse.ArgumentParser(description="bfcache 后退实验本地服务器")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--site", default=str(DEFAULT_SITE), help="静态站点目录（默认仓库 site/）")
    ap.add_argument("--log-dir", default=str(REPO_ROOT / "run" / "lab-manual"),
                    help="requests.jsonl / events.jsonl 输出目录")
    ap.add_argument("--mode", choices=["restore", "no-store"], default="restore",
                    help="restore=正常缓存头(可 bfcache)；no-store=全部 no-store(对照用)")
    args = ap.parse_args()

    site_root = Path(args.site).resolve()
    if not site_root.is_dir():
        print(f"[server] site 目录不存在: {site_root}", file=sys.stderr)
        return 2
    log_dir = Path(args.log_dir).resolve()
    log_dir.mkdir(parents=True, exist_ok=True)

    LabHandler.site_root = site_root
    LabHandler.log_dir = log_dir
    LabHandler.mode = args.mode

    httpd = ThreadingHTTPServer((args.host, args.port), LabHandler)
    actual_port = httpd.server_address[1]
    print("=" * 72)
    print(" bfcache 实验服务器已启动")
    print(f"   站点目录 : {site_root}")
    print(f"   日志目录 : {log_dir}")
    print(f"   缓存模式 : {args.mode}")
    print(f"   词典页   : http://{args.host}:{actual_port}/index.html")
    print(f"   版式说明 : http://{args.host}:{actual_port}/layout.html")
    print(f"   记录查看 : http://{args.host}:{actual_port}/logs.html")
    print(f"   健康检查 : http://{args.host}:{actual_port}/api/health")
    print("   Ctrl+C 停止")
    print("=" * 72)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[server] 收到中断，退出。")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
