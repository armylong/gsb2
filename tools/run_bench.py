#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
同脚本浏览器对比基准（需求 5）。

在本机真实 Google Chrome（Playwright 驱动）中，对两个版本执行**完全相同**的
一段快速缩放 + 平移 + 点击脚本：
    web/index.html  -> smart 智能调度版
    web/naive.html  -> naive 基线对照版

采集三类核心指标 + 辅助证据：
  1. 同时在途请求：浏览器网络层事件独立计数（峰值/时序），并与页面内
     window.__METRICS__ 的应用层记录互证；
  2. 被使用图块比例：以渲染器实际上屏绘制（metrics.noteTileDrawn）为准，
     usedUnique / requestedUnique；
  3. 画面响应时间：每段移动的 mark（页面 performance 时钟）到目标分区
     首张图块实际绘制事件的延迟；
  另采集 rAF 帧耗时、取消/失败数、缓存命中、点击说明卡片、JS 错误与截图。

另外在独立故障服务器（--fail 图块）上验证需求 4 的缩略图兜底与继续导航。

产出：
  bench/results/benchmark.json   全部原始数据
  bench/results/shots/*.png       关键时刻截图
报告由 tools/build_report.py 生成 report.md / report.html。

用法：
  python3 tools/run_bench.py                # 每版 2 轮 + 故障场景
  python3 tools/run_bench.py --runs 1 --skip-fault   # 快速自检
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "bench" / "results"
SHOTS = RESULTS / "shots"

# 与 web/js/common/camera.js 中 wheel 因子保持一致
WHEEL_DELTA = 120
WHEEL_FACTOR_PER_TICK = math.exp(0.0016 * WHEEL_DELTA)  # 放大一个 tick 的倍数

# 同一段脚本：(分区, 目标缩放 k)。10 段覆盖全部 10 个分区，顺序刻意跨区来回跳跃，
# 每段都含“缩放 + 快速平移”，段间几乎不停留 —— 复现“一边缩放一边换区域”的竞速场景。
LEGS = [
    ("z05", 3.2),
    ("z09", 3.3),
    ("z02", 2.6),
    ("z10", 3.6),
    ("z03", 2.4),
    ("z08", 3.5),
    ("z01", 2.2),
    ("z06", 3.0),
    ("z04", 2.8),
    ("z07", 3.4),
]
REVISIT_ZONE = "z03"
CLICK_ZONES = ["z03", "z07"]
VIEWPORT = {"width": 1440, "height": 900}


# ---------------------------------------------------------------- 服务器
class LatencyServer:
    def __init__(self, port: int, fail: str = ""):
        self.port = port
        self.log_path = RESULTS / f"server-{port}.log"
        self.log_fh = open(self.log_path, "wb")
        cmd = [sys.executable, str(ROOT / "tools" / "serve.py"),
               "--port", str(port), "--latency-base", "140", "--latency-span", "260"]
        if fail:
            cmd += ["--fail", fail]
        self.proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=self.log_fh,
                                     stderr=subprocess.STDOUT)

    def wait_health(self, timeout: float = 20.0) -> None:
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"server {self.port} exited early; see {self.log_path}")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/__health", timeout=1) as r:
                    if r.status == 200:
                        return
            except OSError as e:
                last = e
            time.sleep(0.25)
        raise RuntimeError(f"server {self.port} not healthy: {last}; log={self.log_path}")

    def stop(self) -> None:
        try:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        finally:
            self.log_fh.close()


# ---------------------------------------------------------------- 网络采集
class NetLog:
    """用 Playwright 网络事件独立统计在途并发，不依赖页面自报。"""

    def __init__(self, page):
        self.t0 = time.monotonic()
        self.events = []
        self.responses = []
        self.inflight = 0
        self.peak = 0
        self.tile_inflight = 0
        self.tile_peak = 0
        self.tile_count = 0
        self.all_count = 0
        self.status_counts = {}
        self.failed_urls = []
        page.on("request", self._on_req)
        page.on("requestfinished", self._on_fin)
        page.on("requestfailed", self._on_fail)
        page.on("response", self._on_resp)

    def _ts(self):
        return round((time.monotonic() - self.t0) * 1000)

    def _is_tile(self, url: str) -> bool:
        return "/assets/tiles/" in url

    def _on_req(self, req):
        url = req.url
        self.all_count += 1
        is_tile = self._is_tile(url)
        if is_tile:
            self.tile_count += 1
        self.inflight += 1
        self.peak = max(self.peak, self.inflight)
        if is_tile:
            self.tile_inflight += 1
            self.tile_peak = max(self.tile_peak, self.tile_inflight)
        self.events.append({"k": "req", "t": self._ts(), "tile": is_tile, "url": url})

    def _on_fin(self, req):
        self.inflight = max(0, self.inflight - 1)
        if self._is_tile(req.url):
            self.tile_inflight = max(0, self.tile_inflight - 1)
        self.events.append({"k": "done", "t": self._ts(), "url": req.url})

    def _on_fail(self, req):
        self.inflight = max(0, self.inflight - 1)
        is_tile = self._is_tile(req.url)
        if is_tile:
            self.tile_inflight = max(0, self.tile_inflight - 1)
        self.failed_urls.append(req.url)
        self.events.append({"k": "fail", "t": self._ts(), "tile": is_tile, "url": req.url})

    def _on_resp(self, resp):
        self.status_counts[str(resp.status)] = self.status_counts.get(str(resp.status), 0) + 1
        self.responses.append({"t": self._ts(), "status": resp.status, "url": resp.url})

    def summary(self):
        return {
            "allRequests": self.all_count,
            "tileRequests": self.tile_count,
            "peakInflight": self.peak,
            "tilePeakInflight": self.tile_peak,
            "statusCounts": self.status_counts,
            "failedUrls": self.failed_urls[:20],
        }


# ---------------------------------------------------------------- 手势原语（全部真实输入事件）
def canvas_box(page):
    return page.locator("#canvas").bounding_box()


def cam_state(page):
    return page.evaluate("() => window.__APP__.camera.state()")


def mark(page, name):
    page.evaluate("(n) => window.__METRICS__.mark(n)", name)


def wait_ready(page, timeout=20000):
    page.wait_for_function("() => window.__APP_READY__ === true", timeout=timeout)
    page.wait_for_timeout(500)


def zoom_to_k(page, target_k, box):
    """在画布中心用真实滚轮把相机缩放到目标 k（按 camera.js 的因子换算有符号 tick 数）。"""
    st = cam_state(page)
    k = st["k"]
    ratio_log = math.log(target_k / k)
    if abs(ratio_log) < 0.08:
        return  # 已在目标的一个 tick 范围内
    ticks = int(round(ratio_log / math.log(WHEEL_FACTOR_PER_TICK)))
    if ticks == 0:
        ticks = 1 if ratio_log > 0 else -1
    cx = box["x"] + box["width"] / 2
    cy = box["y"] + box["height"] / 2
    page.mouse.move(cx, cy)
    delta = -WHEEL_DELTA if ticks > 0 else WHEEL_DELTA
    for _ in range(abs(ticks)):
        page.mouse.wheel(0, delta)
        page.wait_for_timeout(8)


def pan_to_zone(page, zone, box):
    """单次连续真实拖拽把目标分区中心移到画布中心。

    拖拽起点为画布中心，总位移等于“目标中心当前屏幕位置 → 画布中心”的差值；
    终点可能在视口外（大跨距快速平移），依靠 pointer capture 事件仍回到画布，
    相机按指针位移 1:1 平移（已实测 3000px 级位移精确生效）。
    """
    zcx = (zone["x0"] + zone["x1"]) / 2
    zcy = (zone["y0"] + zone["y1"]) / 2
    st = cam_state(page)
    sx = zcx * st["k"] + st["ox"]
    sy = zcy * st["k"] + st["oy"]
    dx = (box["width"] / 2) - sx
    dy = (box["height"] / 2) - sy
    if math.hypot(dx, dy) < 8:
        return
    cx = box["x"] + box["width"] / 2
    cy = box["y"] + box["height"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move(cx + dx, cy + dy, steps=14)
    page.mouse.up()
    page.wait_for_timeout(12)


def click_canvas_center(page, box):
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)


def read_card(page):
    return page.evaluate(
        "() => { const c=document.getElementById('zone-card');"
        "return {visible:!c.hidden, code:document.getElementById('zc-code').textContent,"
        "name:document.getElementById('zc-name').textContent, desc:document.getElementById('zc-desc').textContent}; }")


def shot(page, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(path))


# ---------------------------------------------------------------- 同一段脚本
def run_main_script(page, zones_by_id, tag):
    box = canvas_box(page)
    shot(page, SHOTS / f"{tag}-01-overview.png")

    # 需求 2 的网络侧证据：此时不应有任何细图清单/图块请求
    lazy_ok = page.evaluate(
        "() => !window.__APP__.getState().detailActive && "
        "document.getElementById('hud-net').textContent.includes('缩略图模式')")

    mark(page, "seq-start")
    # ===== 竞速爆发窗口：10 段快速缩放+平移，两版此段输入逐事件相同 =====
    mark(page, "sweep-start")

    checks = []
    for i, (zid, k_target) in enumerate(LEGS):
        zone = zones_by_id[zid]
        mark(page, f"leg-{zid}-go")
        # 先在当前中心缩放到目标级别（首段由此从 fit 进入细节），再单次快速拖拽定位，
        # 保证平移时世界宽度已大于画布、clamp 不会把位移钳回居中
        zoom_to_k(page, k_target, box)
        pan_to_zone(page, zone, box)
        mark(page, f"leg-{zid}-settle")
        chk = page.evaluate(
            "(zid) => { const a = window.__APP__; const c = a.camera.centerWorld();"
            "const b = a.camera.viewBounds();"
            "const cz = a.zones.find(zz => c.x >= zz.x0 && c.x <= zz.x1 && c.y >= zz.y0 && c.y <= zz.y1);"
            "return { zid, k: Math.round(a.camera.k * 100) / 100, cx: Math.round(c.x), cy: Math.round(c.y),"
            " centerZone: cz ? cz.id : null, bounds: {x0:Math.round(b.x0), y0:Math.round(b.y0),"
            " x1:Math.round(b.x1), y1:Math.round(b.y1)} }; }", zid)
        checks.append(chk)
        if zid == "z03":
            page.wait_for_timeout(150)
            shot(page, SHOTS / f"{tag}-mid-z03.png")
        # 到点后的短暂停留（与图块延迟同量级），用于观察“当前位置细图优先上屏”
        page.wait_for_timeout(500)

    # 爆发结束后停在最终分区 z07，固定观察 900ms，让“当前位置细图”上屏
    page.wait_for_timeout(900)
    shot(page, SHOTS / f"{tag}-burst-final.png")
    mark(page, "sweep-end")

    # ===== 恢复 / 功能验证阶段（不计入竞速窗口）=====
    # 重返已访问的 z03：验证缓存辨认 / 命中响应
    mark(page, "revisit-z03-go")
    pan_to_zone(page, zones_by_id[REVISIT_ZONE], box)
    zoom_to_k(page, 3.2, box)
    mark(page, "revisit-z03-settle")
    revisit_check = page.evaluate(
        "() => { const a=window.__APP__; const c=a.camera.centerWorld();"
        "const cz=a.zones.find(zz=>c.x>=zz.x0&&c.x<=zz.x1&&c.y>=zz.y0&&c.y<=zz.y1);"
        "return { k: a.camera.k, centerZone: cz?cz.id:null }; }")
    page.wait_for_timeout(950)
    shot(page, SHOTS / f"{tag}-revisit-z03.png")
    cache_panel_text = page.evaluate("() => document.getElementById('cache-panel').innerText")

    # 真实点击分区 -> 一句说明（z03）
    click_canvas_center(page, box)
    page.wait_for_timeout(450)
    card_z03 = read_card(page)
    shot(page, SHOTS / f"{tag}-click-z03.png")

    # 再移动到爆发终点 z07 并点击
    mark(page, "click-z07-go")
    pan_to_zone(page, zones_by_id["z07"], box)
    zoom_to_k(page, 2.8, box)
    page.wait_for_timeout(350)
    click_canvas_center(page, box)
    page.wait_for_timeout(450)
    card_z07 = read_card(page)
    shot(page, SHOTS / f"{tag}-click-z07.png")

    # 真实点击“复位缩略”按钮，回到初始总览
    page.click("#btn-reset")
    page.wait_for_timeout(550)
    reset_state = page.evaluate("() => window.__APP__.getState()")
    shot(page, SHOTS / f"{tag}-reset.png")

    mark(page, "seq-end")
    page.wait_for_timeout(1600)  # 等晚到请求落地/取消完成

    return {
        "lazyInitialOk": bool(lazy_ok),
        "legChecks": checks,
        "revisitCheck": revisit_check,
        "cachePanelText": cache_panel_text,
        "cardZ03": card_z03,
        "cardZ07": card_z07,
        "resetState": reset_state,
    }


# ---------------------------------------------------------------- 单轮对比
def run_version(browser, version, port, run_idx):
    url = f"http://127.0.0.1:{port}/{'index.html' if version == 'smart' else 'naive.html'}"
    context = browser.new_context(viewport=VIEWPORT, locale="zh-CN")
    page = context.new_page()
    page.set_default_timeout(20000)
    page_errors, console_errors = [], []
    page.on("pageerror", lambda e: page_errors.append(str(e)[:500]))
    page.on("console", lambda m: console_errors.append(f"{m.type}: {m.text}"[:300]) if m.type == "error" else None)
    net = NetLog(page)

    t_start = time.monotonic()
    page.goto(url, wait_until="domcontentloaded")
    wait_ready(page)

    zones = page.evaluate("() => window.__APP__.zones")
    zones_by_id = {z["id"]: z for z in zones}

    tag = f"{version}-r{run_idx}"
    observations = run_main_script(page, zones_by_id, tag)

    metrics = page.evaluate("() => window.__METRICS__.snapshot()")
    end_state = page.evaluate("() => window.__APP__.getState()")
    duration_ms = round((time.monotonic() - t_start) * 1000)
    ua = page.evaluate("() => navigator.userAgent")

    result = {
        "version": version,
        "run": run_idx,
        "url": url,
        "userAgent": ua,
        "durationMs": duration_ms,
        "net": net.summary(),
        "metrics": metrics,
        "endState": end_state,
        "observations": observations,
        "pageErrors": page_errors,
        "consoleErrors": [e for e in console_errors if "favicon" not in e],
        "shots": [f"shots/{tag}-{name}.png" for name in
                  ("01-overview", "mid-z03", "burst-final", "revisit-z03",
                   "click-z03", "click-z07", "reset")],
    }
    context.close()
    return result


# ---------------------------------------------------------------- 故障兜底场景
def run_fault_scenario(browser, port):
    url = f"http://127.0.0.1:{port}/index.html"
    context = browser.new_context(viewport=VIEWPORT, locale="zh-CN")
    page = context.new_page()
    page_errors = []
    page.on("pageerror", lambda e: page_errors.append(str(e)[:500]))
    net = NetLog(page)
    page.goto(url, wait_until="domcontentloaded")
    wait_ready(page)
    page.wait_for_timeout(500)
    zones = page.evaluate("() => window.__APP__.zones")
    zones_by_id = {z["id"]: z for z in zones}
    box = canvas_box(page)

    shot(page, SHOTS / "fault-01-overview.png")
    # 先放大进入细节（初始中心 z05/z06），再快速平移到 z04，避免 fit 级平移被 clamp
    zoom_to_k(page, 3.2, box)
    pan_to_zone(page, zones_by_id["z04"], box)
    page.wait_for_timeout(2000)
    state1 = page.evaluate("() => window.__APP__.getState()")
    metrics1 = page.evaluate("() => window.__METRICS__.snapshot()")
    shot(page, SHOTS / "fault-02-z04-fallback.png")

    click_canvas_center(page, box)
    page.wait_for_timeout(400)
    card = read_card(page)
    shot(page, SHOTS / "fault-03-z04-card.png")

    # 失败状态下继续平移找路
    pan_to_zone(page, zones_by_id["z03"], box)
    page.wait_for_timeout(900)
    pan_to_zone(page, zones_by_id["z04"], box)
    zoom_to_k(page, 3.0, box)
    page.wait_for_timeout(1200)
    state2 = page.evaluate("() => window.__APP__.getState()")
    shot(page, SHOTS / "fault-04-continue-nav.png")

    # 重试按钮（故障服务器仍会 500，用于确认重试路径不崩溃、缩略图底层仍在）
    page.click("#btn-retry")
    page.wait_for_timeout(1200)
    state3 = page.evaluate("() => window.__APP__.getState()")
    metrics3 = page.evaluate("() => window.__METRICS__.snapshot()")
    shot(page, SHOTS / "fault-05-after-retry.png")

    result = {
        "url": url,
        "failTiles": ["z04-r1c1", "z05-r0c0"],
        "stateAfterLoad": state1,
        "stateAfterNav": state2,
        "stateAfterRetry": state3,
        "cardZ04": card,
        "metricsAfterLoad": {
            "counts": metrics1["counts"],
            "usedTiles": metrics1["usedTiles"],
            "requests": metrics1["requests"],
        },
        "metricsAfterRetry": {"counts": metrics3["counts"]},
        "net": net.summary(),
        "pageErrors": page_errors,
        "shots": ["shots/fault-01-overview.png", "shots/fault-02-z04-fallback.png",
                  "shots/fault-03-z04-card.png", "shots/fault-04-continue-nav.png",
                  "shots/fault-05-after-retry.png"],
    }
    context.close()
    return result


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=2)
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--fault-port", type=int, default=8766)
    ap.add_argument("--skip-fault", action="store_true")
    ap.add_argument("--headed", action="store_true", help="有头模式（默认无头 Chrome）")
    args = ap.parse_args()

    RESULTS.mkdir(parents=True, exist_ok=True)
    SHOTS.mkdir(parents=True, exist_ok=True)

    server = LatencyServer(args.port)
    fault_server = None if args.skip_fault else LatencyServer(
        args.fault_port, fail="z04-r1c1,z05-r0c0")
    try:
        server.wait_health()
        if fault_server:
            fault_server.wait_health()

        runs = []
        fault = None
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not args.headed)
            ua = browser.version
            # 交替顺序，减少时间漂移影响
            for i in range(1, args.runs + 1):
                for version in ("smart", "naive"):
                    print(f"[bench] run {i}/{args.runs} version={version} ...", flush=True)
                    r = run_version(browser, version, args.port, i)
                    m = r["metrics"]
                    print(f"        peakApp={m['peakInFlight']} peakNet={r['net']['peakInflight']} "
                          f"tileReq={r['net']['tileRequests']} used={len(m['usedTiles'])}/"
                          f"{len(m['requestedUnique'])} counts={m['counts']} "
                          f"legPaints={len(m['drawReports'])} errs={len(r['pageErrors'])}",
                          flush=True)
                    runs.append(r)
            if fault_server:
                print("[bench] fault fallback scenario ...", flush=True)
                fault = run_fault_scenario(browser, args.fault_port)
                print(f"        fault counts={fault['metricsAfterLoad']['counts']} "
                      f"banner={fault['stateAfterLoad']['bannerVisible']} "
                      f"card={fault['cardZ04']['name']}", flush=True)
            browser.close()

        report = {
            "meta": {
                "generatedAt": datetime.now().isoformat(timespec="seconds"),
                "browserChannel": "Google Chrome (Playwright, channel=chrome)",
                "browserVersion": ua,
                "headless": not args.headed,
                "viewport": VIEWPORT,
                "latency": {"baseMs": 140, "spanMs": 260,
                            "profile": "md5(tileId) 确定性延迟，两版同条件"},
                "wheel": {"deltaY": WHEEL_DELTA, "factorPerTick": round(WHEEL_FACTOR_PER_TICK, 4)},
                "legs": LEGS,
                "revisitZone": REVISIT_ZONE,
                "runsPerVersion": args.runs,
            },
            "runs": runs,
            "fault": fault,
        }
        out = RESULTS / "benchmark.json"
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[bench] raw data -> {out}", flush=True)
        print("[bench] 下一步：python3 tools/build_report.py", flush=True)
    finally:
        server.stop()
        if fault_server:
            fault_server.stop()


if __name__ == "__main__":
    raise SystemExit(main())
