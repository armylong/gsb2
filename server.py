#!/usr/bin/env python3
"""攀岩动作对照复盘 —— 零依赖本地服务器。

只使用 Python 标准库：
  GET /                      复盘网页（web/index.html）
  GET /app.js /styles.css    首屏脚本与样式（体积很小，无任何外部依赖）
  GET /api/catalog           路线 + 动作目录 + 试做记录元数据（不含逐帧图）
  GET /api/align?route=&a=&b=  两次记录的共有标记对齐轨道（只含帧号映射）
  GET /api/frame?route=&session=&f=  当前这一帧的合成 SVG 逐帧图（按需单张）

用法：
  python3 server.py            # 默认 http://127.0.0.1:8765
  python3 server.py --port 9000
  python3 server.py --open    # 启动后用默认浏览器打开
"""

from __future__ import annotations

import argparse
import gzip
import json
import mimetypes
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from climb.alignment import AlignmentError, build_alignment  # noqa: E402
from climb.svg import render_frame_svg  # noqa: E402

WEB = ROOT / "web"
DATA = ROOT / "data"
POSES = DATA / "poses"

COMPRESSIBLE = ("text/", "application/javascript", "application/json", "image/svg+xml")

_catalog_lock = threading.Lock()
_catalog: dict | None = None
_poses_cache: dict[str, list] = {}
_poses_lock = threading.Lock()


def load_catalog() -> dict:
    global _catalog
    with _catalog_lock:
        if _catalog is None:
            _catalog = json.loads((DATA / "catalog.json").read_text(encoding="utf-8"))
        return _catalog


def get_route(route_id: str) -> dict | None:
    for route in load_catalog()["routes"]:
        if route["id"] == route_id:
            return route
    return None


def get_session(route: dict, session_id: str) -> dict | None:
    for s in route["sessions"]:
        if s["id"] == session_id:
            return s
    return None


def load_poses(session_id: str) -> list:
    with _poses_lock:
        if session_id not in _poses_cache:
            path = POSES / f"{session_id}.json"
            if not path.exists():
                raise FileNotFoundError(session_id)
            _poses_cache[session_id] = json.loads(path.read_text(encoding="utf-8"))
        return _poses_cache[session_id]


class Handler(BaseHTTPRequestHandler):
    server_version = "ClimbReview/1.0"
    protocol_version = "HTTP/1.1"

    # 安静一点但保留真实请求记录到 stderr。
    def log_message(self, fmt: str, *args) -> None:  # noqa: A003
        sys.stderr.write(f"[http] {self.address_string()} {fmt % args}\n")
        sys.stderr.flush()

    # ---- 基础响应 ----
    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        *,
        cache_control: str | None = None,
        etag: str | None = None,
        gzip_ok: bool = True,
        extra_headers: list[tuple[str, str]] | None = None,
    ) -> None:
        accept_gzip = "gzip" in (self.headers.get("Accept-Encoding") or "")
        encoding = None
        payload = body
        if gzip_ok and accept_gzip and len(body) > 256 and any(
            content_type.startswith(t) for t in COMPRESSIBLE
        ):
            payload = gzip.compress(body, compresslevel=6, mtime=0)
            encoding = "gzip"

        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        if encoding:
            self.send_header("Content-Encoding", encoding)
            self.send_header("Vary", "Accept-Encoding")
        if cache_control:
            self.send_header("Cache-Control", cache_control)
        if etag:
            self.send_header("ETag", etag)
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in extra_headers or []:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def _send_json(self, obj, status: int = HTTPStatus.OK, *, cache_control: str = "no-cache") -> None:
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8", cache_control=cache_control)

    def _send_error_json(self, status: int, message: str) -> None:
        self._send_json({"error": message}, status=status)

    # ---- 路由 ----
    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()

    def do_GET(self) -> None:  # noqa: N802
        try:
            parsed = urlparse(self.path)
            path = parsed.path
            query = parse_qs(parsed.query)

            if path == "/api/health":
                self._send_json({"ok": True})
                return
            if path == "/api/catalog":
                body = (DATA / "catalog.json").read_bytes()
                self._send_bytes(
                    HTTPStatus.OK, body, "application/json; charset=utf-8",
                    cache_control="public, max-age=60",
                    etag=f'"catalog-{len(body)}"',
                )
                return
            if path == "/api/align":
                self._handle_align(query)
                return
            if path == "/api/frame":
                self._handle_frame(query)
                return
            self._serve_static(path)
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:  # noqa: BLE001 - 本地服务器把错误返回给页面即可
            try:
                self._send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, f"{type(exc).__name__}: {exc}")
            except Exception:
                pass

    def _handle_align(self, query: dict[str, list[str]]) -> None:
        route_id = (query.get("route") or [""])[0]
        sid_a = (query.get("a") or [""])[0]
        sid_b = (query.get("b") or [""])[0]
        route = get_route(route_id)
        if route is None:
            self._send_error_json(HTTPStatus.NOT_FOUND, f"未知路线: {route_id}")
            return
        if get_session(route, sid_a) is None or get_session(route, sid_b) is None:
            self._send_error_json(HTTPStatus.NOT_FOUND, f"未知试做记录: {sid_a} / {sid_b}")
            return
        if sid_a == sid_b:
            self._send_error_json(HTTPStatus.BAD_REQUEST, "对照需要选择两次不同的试做记录")
            return
        try:
            align = build_alignment(route, sid_a, sid_b)
        except AlignmentError as exc:
            self._send_error_json(HTTPStatus.UNPROCESSABLE_ENTITY, str(exc))
            return
        self._send_json(align, cache_control="no-cache")

    def _handle_frame(self, query: dict[str, list[str]]) -> None:
        route_id = (query.get("route") or [""])[0]
        sid = (query.get("session") or [""])[0]
        f_raw = (query.get("f") or [""])[0]
        route = get_route(route_id)
        if route is None:
            self._send_error_json(HTTPStatus.NOT_FOUND, f"未知路线: {route_id}")
            return
        session = get_session(route, sid)
        if session is None:
            self._send_error_json(HTTPStatus.NOT_FOUND, f"未知试做记录: {sid}")
            return
        try:
            frame = int(f_raw)
        except ValueError:
            self._send_error_json(HTTPStatus.BAD_REQUEST, "帧号必须是整数")
            return
        if not (0 <= frame < int(session["frameCount"])):
            self._send_error_json(
                HTTPStatus.RANGE_NOT_SATISFIABLE,
                f"帧号 {frame} 超出 {sid} 的 0..{int(session['frameCount']) - 1}",
            )
            return
        try:
            poses = load_poses(sid)
            pose = poses[frame]
        except (FileNotFoundError, IndexError) as exc:
            self._send_error_json(HTTPStatus.NOT_FOUND, f"缺少帧姿态数据: {sid}#{frame} ({exc})")
            return

        svg = render_frame_svg(route, session, frame, pose)
        body = svg.encode("utf-8")
        etag = f'"{sid}-{frame}-{len(body)}"'
        inm = self.headers.get("If-None-Match")
        if inm and inm == etag:
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            return
        self._send_bytes(
            HTTPStatus.OK, body, "image/svg+xml; charset=utf-8",
            cache_control="public, max-age=86400", etag=etag,
        )

    def _serve_static(self, path: str) -> None:
        if path in ("/", ""):
            fs_path = WEB / "index.html"
            ctype = "text/html; charset=utf-8"
        else:
            # 防路径穿越：只允许 web 目录内的普通文件。
            rel = path.lstrip("/")
            fs_path = (WEB / rel).resolve()
            try:
                fs_path.relative_to(WEB.resolve())
            except ValueError:
                self._send_error_json(HTTPStatus.FORBIDDEN, "非法路径")
                return
            if not fs_path.is_file():
                self._send_error_json(HTTPStatus.NOT_FOUND, f"资源不存在: {path}")
                return
            ctype = mimetypes.guess_type(str(fs_path))[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript",):
                ctype += "; charset=utf-8"
        body = fs_path.read_bytes()
        # 带内容哈希的静态资源可以长缓存；html 每次校验。
        cache = "no-cache" if fs_path.name == "index.html" else "public, max-age=300"
        self._send_bytes(HTTPStatus.OK, body, ctype, cache_control=cache)


def main() -> int:
    parser = argparse.ArgumentParser(description="攀岩动作对照复盘本地服务器")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open", action="store_true", help="启动后打开浏览器")
    args = parser.parse_args()

    # 启动前先把数据读一遍，数据有问题立即失败，而不是等请求时才暴露。
    load_catalog()
    for route in load_catalog()["routes"]:
        for s in route["sessions"]:
            load_poses(s["id"])

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    actual_port = httpd.server_address[1]
    url = f"http://{args.host}:{actual_port}/"
    sys.stderr.write(f"[climb-review] 服务已启动: {url}  (Ctrl+C 停止)\n")
    sys.stderr.flush()
    # 供自动化验证脚本读取的机器可读行。
    print(f"LISTEN {url}", flush=True)
    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        sys.stderr.write("\n[climb-review] 已停止\n")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
