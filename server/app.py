"""本地校版台服务: 静态前端 + 模拟扫描瓦片 API。

瓦片状态机(每个版本独立):
  present  已到(可下载);
  pending  已知会补但尚未到 -> 前端显示"细图未到", 可先看粗图;
  missing  该版本根本没扫到(coverage 外) -> 前端显示"未扫到", 永不翻成 present。

补扫模拟:
  POST /api/control/arrivals/start  按速率持续把 pending -> present;
  POST /api/control/arrivals/stop   停止;
  POST /api/control/reset           回到初始状态(每次冷开测试前调用)。
冷开统计需要可重复, 因此初始状态由确定性规则给出, 不随机。
"""
import io
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import sample_artwork as art
from . import render

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"

TILE = render.TILE
LEVELS = render.LEVELS

# ---- 每版本的初始瓦片状态(确定性) --------------------------------------

def grid_dims(meta, level):
    s = render.SCALE_OF_LEVEL[level]
    nw = (meta["nativeW"] + s - 1) // s
    nh = (meta["nativeH"] + s - 1) // s
    return (nw + TILE - 1) // TILE, (nh + TILE - 1) // TILE


def _initial_state(meta):
    """返回 {(level, tx, ty): state}，只登记非 full-present 的瓦片；
    其余默认 present。coverage 外的瓦片登记为 missing。"""
    state = {}
    xf = render.Xform(meta)
    poly = meta["coverage"]
    for level in range(LEVELS):
        gx, gy = grid_dims(meta, level)
        s = render.SCALE_OF_LEVEL[level]
        for ty in range(gy):
            for tx in range(gx):
                nx0, ny0 = tx * TILE * s, ty * TILE * s
                nx1, ny1 = min(meta["nativeW"], nx0 + TILE * s), \
                           min(meta["nativeH"], ny0 + TILE * s)
                corners = [xf.art_of_native(nx0, ny0), xf.art_of_native(nx1, ny0),
                           xf.art_of_native(nx1, ny1), xf.art_of_native(nx0, ny1)]
                ax0 = max(0, min(p[0] for p in corners))
                ay0 = max(0, min(p[1] for p in corners))
                ax1 = min(art.AW, max(p[0] for p in corners))
                ay1 = min(art.AH, max(p[1] for p in corners))
                cov = render._tile_coverage((ax0, ay0, ax1, ay1), poly)
                key = (level, tx, ty)
                if cov == "none":
                    state[key] = "missing"
                elif meta["id"] in ("B", "B2") and level <= 3 and cov != "none":
                    # 细图层: 按确定性规则挑出一部分"迟到细图"
                    h = (tx * 73856093) ^ (ty * 19349663) ^ (level * 83492791)
                    if meta["id"] == "B":
                        if h % 100 < 35:
                            state[key] = "pending"
                    else:
                        if h % 100 < 55:
                            state[key] = "pending"
    return state


class TileStore:
    def __init__(self):
        self.lock = threading.RLock()
        self.metas = {m["id"]: m for m in art.versions_meta()}
        self.states = {vid: _initial_state(m) for vid, m in self.metas.items()}
        self.arrival_thread = None
        self.arrival_stop = threading.Event()
        # 渲染内存缓存(只缓存粗层小图)
        self.img_cache = {}
        self.cache_lock = threading.Lock()

    def reset(self):
        with self.lock:
            self.stop_arrivals()
            self.states = {vid: _initial_state(m) for vid, m in self.metas.items()}
            with self.cache_lock:
                self.img_cache.clear()

    def state_of(self, vid, level, tx, ty):
        return self.states[vid].get((level, tx, ty), "present")

    def pending_count(self, vid):
        with self.lock:
            return sum(1 for v in self.states[vid].values() if v == "pending")

    def start_arrivals(self, rate_per_sec=40.0):
        with self.lock:
            self.stop_arrivals()
            self.arrival_stop = threading.Event()
            stop = self.arrival_stop

            def runner():
                interval = 1.0 / rate_per_sec
                while not stop.is_set():
                    time.sleep(interval)
                    with self.lock:
                        progressed = False
                        for vid in self.states:
                            for k, v in self.states[vid].items():
                                if v == "pending":
                                    self.states[vid][k] = "present"
                                    progressed = True
                                    break
                            if progressed:
                                break
                        if not progressed:
                            return

            t = threading.Thread(target=runner, daemon=True)
            self.arrival_thread = t
            t.start()

    def stop_arrivals(self):
        if self.arrival_thread:
            self.arrival_stop.set()
            self.arrival_thread = None

    def get_tile_image(self, vid, level, tx, ty):
        meta = self.metas[vid]
        gx, gy = grid_dims(meta, level)
        if not (0 <= tx < gx and 0 <= ty < gy):
            return None, "invalid"
        st = self.state_of(vid, level, tx, ty)
        if st != "present":
            return None, st
        cache_key = (vid, level, tx, ty)
        with self.cache_lock:
            buf = self.img_cache.get(cache_key)
        if buf is None:
            img = render.render_tile(meta, level, tx, ty)
            if img is None:
                return None, "missing"
            buf = io.BytesIO()
            img.save(buf, format="PNG", optimize=True)
            buf = buf.getvalue()
            if level >= 4:  # 只缓存粗层
                with self.cache_lock:
                    self.img_cache[cache_key] = buf
        return buf, "present"


STORE = TileStore()


def _pack_tile(level, tx, ty):
    # 10 bit tx, 10 bit ty, 其余给 level; tx/ty 均 < 1024
    return (level << 20) | (tx << 10) | ty


def build_manifest():
    out = {"tile": TILE, "levels": LEVELS,
           "scaleOfLevel": render.SCALE_OF_LEVEL,
           "artwork": {"w": art.AW, "h": art.AH},
           "marks": [{"id": m, "x": x, "y": y} for (m, x, y) in art.marks()],
           "versions": []}
    for meta in art.versions_meta():
        gx, gy = grid_dims(meta, 0)
        pending = [_pack_tile(k[0], k[1], k[2])
                   for k, v in STORE.states[meta["id"]].items() if v == "pending"]
        missing = [_pack_tile(k[0], k[1], k[2])
                   for k, v in STORE.states[meta["id"]].items() if v == "missing"]
        out["versions"].append({
            "id": meta["id"], "label": meta["label"], "note": meta["note"],
            "nativeW": meta["nativeW"], "nativeH": meta["nativeH"],
            "den": meta["den"], "fwd": meta["fwd"], "inv": meta["inv"],
            "coverage": meta["coverage"],
            "grid": {"x": gx, "y": gy},
            # 位打包: key=(level<<20)|(tx<<10)|ty, 前端按位解码
            "pending": sorted(pending), "missing": sorted(missing),
        })
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "ProofStation/1.0"

    def log_message(self, fmt, *args):
        pass  # 安静; 测试脚本自己统计

    def _send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, body, ctype, cache=True):
        try:
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control",
                             "max-age=3600" if cache else "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # 客户端在瓦片到达前已换版/取消(stale), 属正常, 静默
            pass

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/manifest":
            return self._send_json(build_manifest())
        if path.startswith("/api/tile/"):
            parts = path.split("/")  # ['', 'api', 'tile', vid, str(lv), str(tx), str(ty)]
            try:
                _, vid, lv, tx, ty = parts[2], parts[3], int(parts[4]), int(parts[5]), int(parts[6])
            except (IndexError, ValueError):
                return self._send_json({"error": "bad tile path"}, 400)
            if vid not in STORE.metas:
                return self._send_json({"error": "unknown version"}, 404)
            body, st = STORE.get_tile_image(vid, lv, tx, ty)
            if st == "present":
                return self._send_bytes(body, "image/png")
            # 用 204 表达"暂时没有图": pending=细图未到, missing=没扫到,
            # 状态以 manifest/轮询为准, 前端不猜测。
            self.send_response(204)
            self.send_header("X-Tile-State", st)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        if path == "/api/state":
            with STORE.lock:
                snap = {}
                for vid in STORE.metas:
                    still_pending = [
                        _pack_tile(k[0], k[1], k[2])
                        for k, v in STORE.states[vid].items() if v == "pending"
                    ]
                    snap[vid] = {"pendingCount": STORE.pending_count(vid),
                                 "pending": sorted(still_pending)}
            return self._send_json(snap)
        return self._serve_static(path)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/control/arrivals/start":
            STORE.start_arrivals()
            return self._send_json({"ok": True})
        if path == "/api/control/arrivals/stop":
            STORE.stop_arrivals()
            return self._send_json({"ok": True})
        if path == "/api/control/reset":
            STORE.reset()
            return self._send_json({"ok": True})
        return self._send_json({"error": "not found"}, 404)

    def _serve_static(self, path):
        if path == "/":
            path = "/index.html"
        safe = (WEB / path.lstrip("/")).resolve()
        if not str(safe).startswith(str(WEB.resolve())) or not safe.is_file():
            self.send_response(404)
            self.end_headers()
            return
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
            ".json": "application/json; charset=utf-8",
        }.get(safe.suffix, "application/octet-stream")
        self._send_bytes(safe.read_bytes(), ctype, cache=False)


def make_server(port=8123):
    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8123)
    args = ap.parse_args()
    srv = make_server(args.port)
    print(f"校版台: http://127.0.0.1:{args.port}/")
    srv.serve_forever()
