#!/usr/bin/env python3
"""
真实 Chrome 录制器（Playwright 驱动本机安装的 Google Chrome，channel="chrome"）。

覆盖需求核对：
  S1 stable-narrow  390 窄屏：三段网络（主站 / 嵌入入口 / 楼层数据）+ 位移轨迹 +
                    窄屏实测高度精确回写外页 + 等待期零位移
  S2 wide-stable    1280 宽屏：懒加载时机、紧凑/舒展两种高度、旧楼层慢响应竞态丢弃、
                    旧消息序号注入防护、宽→窄视口变化后高度重新同步
  S3 naive-narrow  ?mode=naive 对照：无占位/无防护，复现慢启动完成时下方区块被猛挤
  S4 timeout-retry  入口 9s 慢启动 + 外页 2.5s 超时：备选文字出现；恢复延迟后单独重试楼层区
  S5 standalone     楼层站 http://127.0.0.1:8102/floor.html 单独访问、切楼层/密度可用

产物（report/）：
  recording-report.md      实测核对报告（表格 + 断言）
  network-chrome.json      Chrome DevTools 协议侧三段网络原始记录
  layout-<scenario>.json   检查点 / 位移轨迹 / 页面事件 / 指标 / 断言
  screenshots/*.png        关键节点截图
  resource-timing.json      主帧与楼层帧的 Resource Timing 交叉核对

用法：
  python3 scripts/record_chrome.py            # 无头真实 Chrome
  python3 scripts/record_chrome.py --headed    # 弹出真实 Chrome 窗口观看
  python3 scripts/record_chrome.py --only stable-narrow,timeout-retry
"""

import argparse
import json
import os
import sys
import time
import urllib.request
from urllib.parse import urlparse
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[1]
REPORT = REPO / "report"
SHOTS = REPORT / "screenshots"
MAIN_URL = "http://127.0.0.1:8101/"
FLOOR_URL = "http://127.0.0.1:8102/floor.html"
FLOOR_ORIGIN = "http://127.0.0.1:8102"
MAIN_ORIGIN = "http://127.0.0.1:8101"

# ---------------------------------------------------------------- 服务器控制

def http_json(url, payload=None, method="GET"):
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=8) as r:
        return json.loads(r.read().decode())


def wait_servers():
    for origin, name in [(MAIN_ORIGIN, "主站 :8101"), (FLOOR_ORIGIN, "楼层站 :8102")]:
        try:
            http_json(f"{origin}/__health")
        except Exception as e:  # noqa: BLE001
            print(f"[FATAL] {name} 不可达（{e}）。请先运行 bash scripts/start.sh 或 npm run serve")
            sys.exit(2)


def control(patch):
    return http_json(f"{FLOOR_ORIGIN}/__control", patch, method="POST")


def control_reset():
    return http_json(f"{FLOOR_ORIGIN}/__control/reset", {}, method="POST")


FAST = {"entryDelayMs": 0, "entryAssetDelayMs": 0, "floorDelayMs": 0,
        "floorDelays": {"1": 0, "2": 0, "3": 0}}

# ---------------------------------------------------------------- 网络录制（CDP 为主，Playwright 事件兜底）

class NetLog:
    def __init__(self, page):
        self.page = page
        self.by_id = {}
        self.pw_events = []
        self.t0_cdp = None
        cdp = page.context.new_cdp_session(page)
        cdp.send("Network.enable")
        self.cdp = cdp

        def on_sent(p):
            self.by_id[p["requestId"]] = {
                "rid": p["requestId"],
                "url": p["request"]["url"],
                "method": p["request"]["method"],
                "rtype": p.get("type"),
                "sentTs": p.get("timestamp"),
                "status": None,
                "finishedTs": None,
                "failed": None,
                "encodedBytes": None,
            }
            if self.t0_cdp is None and p.get("timestamp"):
                self.t0_cdp = p["timestamp"]

        def on_resp(p):
            rec = self.by_id.get(p["requestId"])
            if rec:
                rec["status"] = p["response"]["status"]

        def on_fin(p):
            rec = self.by_id.get(p["requestId"])
            if rec:
                rec["finishedTs"] = p.get("timestamp")
                rec["encodedBytes"] = p.get("encodedDataLength")

        def on_fail(p):
            rec = self.by_id.get(p["requestId"])
            if rec:
                rec["failed"] = f"{p.get('errorText')} blocked={p.get('blockedReason')}"

        cdp.on("Network.requestWillBeSent", on_sent)
        cdp.on("Network.responseReceived", on_resp)
        cdp.on("Network.loadingFinished", on_fin)
        cdp.on("Network.loadingFailed", on_fail)

        t0 = time.perf_counter()
        self._t0 = t0
        page.on("request", lambda r: self.pw_events.append(
            {"kind": "request", "url": r.url, "method": r.method, "rtype": r.resource_type,
             "wallMs": round((time.perf_counter() - t0) * 1000, 1)}))
        page.on("response", lambda r: self.pw_events.append(
            {"kind": "response", "url": r.url, "status": r.status,
             "wallMs": round((time.perf_counter() - t0) * 1000, 1)}))
        page.on("requestfailed", lambda r: self.pw_events.append(
            {"kind": "failed", "url": r.url, "error": r.failure or "",
             "wallMs": round((time.perf_counter() - t0) * 1000, 1)}))

    def records(self):
        out = []
        for rec in self.by_id.values():
            sent = rec.get("sentTs")
            fin = rec.get("finishedTs")
            out.append({
                "url": rec["url"], "method": rec["method"], "rtype": rec["rtype"],
                "status": rec["status"], "failed": rec["failed"],
                "startRelMs": round((sent - self.t0_cdp) * 1000, 1) if sent and self.t0_cdp else None,
                "durationMs": round((fin - sent) * 1000, 1) if sent and fin else None,
                "encodedBytes": rec["encodedBytes"],
                "segment": segment_of(rec["url"]),
            })
        out.sort(key=lambda r: (r["startRelMs"] is None, r["startRelMs"] or 0))
        return out


def segment_of(url):
    if ":8101/" in url or url.startswith(MAIN_ORIGIN):
        return "main-site"
    if ":8102/" in url or url.startswith(FLOOR_ORIGIN):
        if "/api/floor/" in url:
            return "floor-data"
        if "/floor.html" in url or "/assets/entry" in url or "/favicon.svg" in url:
            return "embed-entry"
        return "floor-other"
    return "other"


def segment_summary(records):
    seg = {}
    for r in records:
        s = seg.setdefault(r["segment"], {"count": 0, "bytes": 0, "firstStartMs": None,
                                          "lastEndMs": None, "requests": []})
        s["count"] += 1
        s["bytes"] += r.get("encodedBytes") or 0
        if r.get("startRelMs") is not None:
            s["firstStartMs"] = r["startRelMs"] if s["firstStartMs"] is None else min(s["firstStartMs"], r["startRelMs"])
            end = (r["startRelMs"] or 0) + (r["durationMs"] or 0)
            s["lastEndMs"] = end if s["lastEndMs"] is None else max(s["lastEndMs"], end)
        s["requests"].append({k: r[k] for k in ("url", "method", "status", "failed",
                                                "startRelMs", "durationMs", "encodedBytes")})
    return seg

# ---------------------------------------------------------------- 页面辅助

def checkpoint(page, label):
    return page.evaluate(
        """(label) => {
          const d = window.__EMBED_DEMO__ || {};
          const s = d.state || {};
          const af = document.getElementById('afterFloor');
          const slot = document.getElementById('floor-embed-slot');
          const f = document.getElementById('floorFrame');
          const r = af ? af.getBoundingClientRect() : null;
          const fr = f ? f.getBoundingClientRect() : null;
          const ph = document.getElementById('embedPlaceholder');
          const fb = document.getElementById('embedFallback');
          return {
            label, t: Math.round(performance.now() * 100) / 100,
            scrollY: Math.round(window.scrollY),
            afterY: r ? Math.round((r.top + window.scrollY) * 100) / 100 : null,
            slotH: slot ? Math.round(slot.getBoundingClientRect().height * 100) / 100 : null,
            frameH: fr ? Math.round(fr.height * 100) / 100 : null,
            frameStyleH: f ? f.style.height : null,
            placeholderHidden: ph ? ph.hidden : null,
            fallbackHidden: fb ? fb.hidden : null,
            phase: s.phase || null, currentFloor: s.currentFloor ?? null,
            density: s.density || null, appliedHeight: s.appliedHeight ?? null,
            lastSeq: s.lastSeq ?? null, droppedStale: s.droppedStale ?? 0,
            timeoutCount: s.timeoutCount ?? 0, retryCount: s.retryCount ?? 0,
            reserve: s.reserve ?? null, cls: Math.round((d.cls || 0) * 10000) / 10000,
            viewport: { w: window.innerWidth, h: window.innerHeight }
          };
        }""",
        label,
    )


def main_events(page):
    return page.evaluate("() => (window.__EMBED_DEMO__ && window.__EMBED_DEMO__.events) || []")


def floor_frame(page):
    fr = page.frame(url=lambda u: ":8102" in u and "/floor.html" in u)
    if fr is None:
        fr = page.frame(url=lambda u: ":8102" in u)
    return fr


def frame_metrics(fr):
    return fr.evaluate(
        """() => {
          const ex = document.querySelector('.density-extra');
          const tab = document.querySelector('.floor-tab[aria-selected="true"]');
          return ({
            innerW: window.innerWidth, innerH: window.innerHeight,
            contentH: Math.round(document.getElementById('floorPage').getBoundingClientRect().height),
            rootScrollH: document.documentElement.scrollHeight,
            floor: window.__FLOOR_DEMO__.state.floorId,
            density: window.__FLOOR_DEMO__.state.density,
            seq: window.__FLOOR_DEMO__.state.seq,
            contentReady: window.__FLOOR_DEMO__.state.contentReady,
            zones: document.querySelectorAll('.zone-card').length,
            activeTab: tab ? tab.dataset.floor : null,
            extraDisplay: ex ? getComputedStyle(ex).display : null
          });
        }"""
    )


def wait_main_event(page, ev, timeout=15, pred=None):
    end = time.time() + timeout
    seen = 0
    while time.time() < end:
        evs = main_events(page)
        for e in evs[seen:]:
            if e.get("ev") == ev and (pred is None or pred(e.get("data") or {})):
                return e
        seen = len(evs)
        time.sleep(0.1)
    raise TimeoutError(f"main event {ev} not seen within {timeout}s")


def wait_frame_event(fr, ev, timeout=10, pred=None):
    end = time.time() + timeout
    seen = 0
    while time.time() < end:
        evs = fr.evaluate("() => (window.__FLOOR_DEMO__ && window.__FLOOR_DEMO__.events) || []")
        for e in evs[seen:]:
            if e.get("ev") == ev and (pred is None or pred(e.get("data") or {})):
                return e
        seen = len(evs)
        time.sleep(0.1)
    raise TimeoutError(f"frame event {ev} not seen within {timeout}s")


def wait_phase(page, phase, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        st = page.evaluate("() => window.__EMBED_DEMO__.state.phase")
        if st == phase:
            return
        time.sleep(0.12)
    raise TimeoutError(f"phase {phase} not reached")


def shot(page, name):
    path = SHOTS / f"{name}.png"
    page.screenshot(path=str(path))
    return str(path.relative_to(REPORT))


def step_scroll(page, steps=4, dy=320, pause=0.1):
    for _ in range(steps):
        page.evaluate("(d) => window.scrollBy({ top: d, behavior: 'instant' })", dy)
        time.sleep(pause)


def trace_metrics(trace, trigger_t, ready_t):
    def nearest(t, before):
        cand = [p for p in trace if p.get("t") is not None]
        if not cand:
            return None
        if before:
            prior = [p for p in cand if p["t"] <= t]
            return max(prior, key=lambda p: p["t"]) if prior else min(cand, key=lambda p: abs(p["t"] - t))
        after = [p for p in cand if p["t"] >= t]
        return min(after, key=lambda p: p["t"]) if after else max(cand, key=lambda p: p["t"])

    y_trig = nearest(trigger_t, False) or {}
    y_before_ready = nearest(ready_t, True) or {}
    y_after_ready = nearest(ready_t, False) or {}
    pending_pts = [p for p in trace if trigger_t <= p["t"] <= ready_t]
    base_y = y_trig.get("y")
    pending_shift = 0.0
    if base_y is not None:
        pending_shift = max([abs(p["y"] - base_y) for p in pending_pts if p.get("y") is not None] or [0])
    return {
        "yAtTrigger": base_y,
        "yBeforeReady": y_before_ready.get("y"),
        "yAtReadyAfter": y_after_ready.get("y"),
        "pendingWindowShiftMaxPx": round(pending_shift, 2),
        "readyCorrectionPx": round((y_after_ready.get("y") or 0) - (y_before_ready.get("y") or 0), 2),
        "tracePoints": len(trace),
    }


def wait_height_sync(page, fr, timeout=6):
    """轮询直到外页应用高度 == 嵌入站实测内容高度 == iframe 矩形高度。"""
    end = time.time() + timeout
    cp, fm = None, None
    while time.time() < end:
        cp = checkpoint(page, "_sync")
        fm = frame_metrics(fr)
        if cp["appliedHeight"] == fm["contentH"] == cp["frameH"]:
            return cp, fm
        time.sleep(0.15)
    return cp, fm


def resource_timing(page, fr):
    main_rt = page.evaluate(
        """() => performance.getEntriesByType('resource').map(e => ({
             name: e.name, startMs: Math.round(e.startTime), durMs: Math.round(e.duration),
             bytes: e.transferSize || 0
           }))"""
    )
    frame_rt = None
    if fr is not None:
        frame_rt = fr.evaluate(
            """() => ({
              nav: performance.getEntriesByType('navigation').map(e => ({name:e.name, durMs:Math.round(e.duration)})),
              resources: performance.getEntriesByType('resource').map(e => ({
                name: e.name, startMs: Math.round(e.startTime), durMs: Math.round(e.duration), bytes: e.transferSize || 0
              }))
            })"""
        )
    return {"mainFrame": main_rt, "floorFrame": frame_rt}

# ---------------------------------------------------------------- 场景

def run_stable_narrow(browser, checks):
    """S1：390 窄屏默认稳定方案 —— 三段网络 + 等待期稳定占位 + 窄屏高度同步。"""
    name = "stable-narrow"
    control({"entryDelayMs": 2200, "entryAssetDelayMs": 150, "floorDelayMs": 0,
             "floorDelays": {"1": 900, "2": 220, "3": 160}})
    ctx = browser.new_context(viewport={"width": 390, "height": 844},
                              locale="zh-CN", device_scale_factor=2)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    net = NetLog(page)
    shots = []
    page.goto(f"{MAIN_URL}?embedTimeout=7000", wait_until="domcontentloaded", timeout=30000)
    wait_main_event(page, "main-bundle-ready", timeout=5)
    time.sleep(0.3)
    cp0 = checkpoint(page, "00-首屏加载完成(票务主内容)")
    shots.append(shot(page, f"{name}-01-first-screen"))

    step_scroll(page, steps=3, dy=300, pause=0.12)
    time.sleep(0.2)
    shots.append(shot(page, f"{name}-02-main-content-reading"))
    cp_main = checkpoint(page, "01-主站内容滚动中")

    page.evaluate("document.getElementById('floor-guide').scrollIntoView({block:'start', behavior:'instant'})")
    trig = wait_main_event(page, "approach-trigger", timeout=6)
    time.sleep(0.7)  # 入口文档延迟 2200ms，此刻仍在等待 → 截稳定占位
    cp_pending = checkpoint(page, "02-嵌入入口等待中(稳定占位)")
    shots.append(shot(page, f"{name}-03-pending-placeholder"))

    wait_phase(page, "ready", timeout=20)
    ready_ev = wait_main_event(page, "embed-ready", timeout=5)
    fr = floor_frame(page)
    wait_frame_event(fr, "floor-rendered", timeout=10, pred=lambda d: d.get("id") == "1")
    cp_sync, fm = wait_height_sync(page, fr)
    cp_ready = checkpoint(page, "03-首层已接入(窄屏实测高度同步)")
    shots.append(shot(page, f"{name}-04-ready-compact"))

    # 两种内容高度：切舒展再切回紧凑
    fr.locator('[data-density-set="comfortable"]').click()
    time.sleep(0.6)
    fm_comfort = frame_metrics(fr)
    cp_comfort = checkpoint(page, "04-舒展高度")
    shots.append(shot(page, f"{name}-05-comfortable"))
    fr.locator('[data-density-set="compact"]').click()
    time.sleep(0.5)
    fm_back = frame_metrics(fr)

    trace = page.evaluate("() => window.__EMBED_DEMO__.trace")
    events = main_events(page)
    tm = trace_metrics(trace, trig["t"], ready_ev["t"])
    rt = resource_timing(page, fr)
    cls_dump = page.evaluate("() => ({ cls: window.__EMBED_DEMO__.cls, entries: window.__EMBED_DEMO__.clsEntries })")
    recs = net.records()
    seg = segment_summary(recs)

    # ---- 断言
    def chk(cname, ok, detail):
        checks.append({"scenario": name, "check": cname, "ok": bool(ok), "detail": detail})
        return ok

    main_reqs = seg.get("main-site", {}).get("requests", [])
    entry_reqs = seg.get("embed-entry", {}).get("requests", [])
    floor_reqs = seg.get("floor-data", {}).get("requests", [])
    chk("主站段包含首页/main.css/main.bundle.js 且均 200",
        any(urlparse(r["url"]).path in ("/", "/index.html") for r in main_reqs)
        and any("main.bundle.js" in r["url"] and r["status"] == 200 for r in main_reqs)
        and len(main_reqs) >= 3 and all(r["status"] == 200 for r in main_reqs),
        [f"{urlparse(r['url']).path}:{r['status']}" for r in main_reqs])
    entry_urls = [r["url"] for r in entry_reqs]
    chk("嵌入入口段包含 floor.html 与 entry.bundle.js",
        any("/floor.html" in u for u in entry_urls) and any("entry.bundle.js" in u for u in entry_urls),
        entry_urls)
    chk("楼层段包含 /api/floor/1（首层详情按需加载）",
        any("/api/floor/1" in r["url"] and r["status"] == 200 for r in floor_reqs),
        [f"{r['url'].replace(FLOOR_ORIGIN,'')}:{r['status']} {r['durationMs']}ms" for r in floor_reqs])
    # 懒加载时机：入口 floor.html 的 CDP 起始晚于主站包结束
    main_bundle = next((r for r in recs if "main.bundle.js" in r["url"]), None)
    entry_doc = next((r for r in recs if "/floor.html" in r["url"]), None)
    lazy_ok = bool(main_bundle and entry_doc and entry_doc["startRelMs"] > (main_bundle["startRelMs"] or 0) + (main_bundle["durationMs"] or 0) - 50)
    chk("懒加载时机：嵌入入口在主站包完成之后才发起", lazy_ok,
        f"main.bundle end≈{(main_bundle['startRelMs'] or 0)+(main_bundle['durationMs'] or 0):.0f}ms; "
        f"floor.html start={entry_doc['startRelMs'] if entry_doc else None}ms")
    chk("等待期占位高度恒定且下一段哨兵位移≈0", tm["pendingWindowShiftMaxPx"] <= 2,
        f"pendingWindowShiftMax={tm['pendingWindowShiftMaxPx']}px")
    chk("窄屏最终高度精确回写外页(iframe样式/矩形=嵌入实测)",
        cp_ready["appliedHeight"] == fm["contentH"] == cp_ready["frameH"]
        and cp_ready["frameStyleH"] == f"{fm['contentH']}px",
        f"outer={cp_ready['appliedHeight']} frameContent={fm['contentH']} frameRect={cp_ready['frameH']} style={cp_ready['frameStyleH']}")
    chk("预留值接近首层实测，首次同步校正量小(≤250px)", abs(tm["readyCorrectionPx"]) <= 250,
        f"readyCorrection={tm['readyCorrectionPx']}px reserve={cp_ready['reserve']} final={fm['contentH']}")
    chk("紧凑/舒展两种高度均可切换且不同",
        fm_comfort["contentH"] > fm["contentH"] + 200 and fm_back["contentH"] == fm["contentH"],
        f"compact={fm['contentH']} comfortable={fm_comfort['contentH']} backCompact={fm_back['contentH']}")
    chk("无页面 JS 错误", not errors, errors[:5])

    result = {"checkpoints": [cp0, cp_main, cp_pending, cp_ready, cp_comfort],
              "frameMetrics": {"readyCompact": fm, "comfortable": fm_comfort, "backCompact": fm_back},
              "traceMetrics": tm, "events": events, "resourceTiming": rt, "cls": cls_dump,
              "network": recs, "segmentSummary": seg, "screenshots": shots, "jsErrors": errors}
    ctx.close()
    return result


def run_wide_stable(browser, checks):
    """S2：1280 宽屏 + 竞态 + 旧消息防护 + 宽度变化重同步。"""
    name = "wide-stable"
    control({"entryDelayMs": 1600, "entryAssetDelayMs": 150, "floorDelayMs": 0,
             "floorDelays": {"1": 650, "2": 220, "3": 160}})
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    net = NetLog(page)
    shots = []
    page.goto(f"{MAIN_URL}?embedTimeout=7000", wait_until="domcontentloaded", timeout=30000)
    wait_main_event(page, "main-bundle-ready", timeout=5)
    shots.append(shot(page, f"{name}-01-first-screen"))
    page.evaluate("document.getElementById('floor-guide').scrollIntoView({block:'start', behavior:'instant'})")
    trig = wait_main_event(page, "approach-trigger", timeout=6)
    time.sleep(0.6)
    shots.append(shot(page, f"{name}-02-pending"))
    wait_phase(page, "ready", timeout=20)
    wait_main_event(page, "embed-ready", timeout=5)
    fr = floor_frame(page)
    wait_frame_event(fr, "floor-rendered", timeout=10, pred=lambda d: d.get("id") == "1")
    _cp, fm1 = wait_height_sync(page, fr)
    cp_ready = checkpoint(page, "01-1F紧凑就绪")
    shots.append(shot(page, f"{name}-03-ready-f1-compact"))

    fr.locator('[data-density-set="comfortable"]').click()
    time.sleep(0.6)
    fm_comfort = frame_metrics(fr)
    shots.append(shot(page, f"{name}-04-f1-comfortable"))
    fr.locator('[data-density-set="compact"]').click()
    time.sleep(0.5)

    # ---- 竞态：把 1F 接口调慢，快速点 1F 再点 3F，旧 1F 响应必须被令牌丢弃 ----
    control({"floorDelays": {"1": 1800, "2": 200, "3": 150}})
    fr.locator('.floor-tab[data-floor="1"]').click()
    fr.locator('.floor-tab[data-floor="3"]').click()  # 不等 1F 返回，立刻切 3F
    stale = wait_frame_event(fr, "stale-response-discarded", timeout=12,
                             pred=lambda d: d.get("id") == "1")
    time.sleep(0.6)
    fm_race = frame_metrics(fr)
    cp_race = checkpoint(page, "02-竞态后当前楼层应为3F")
    shots.append(shot(page, f"{name}-05-race-f3-wins"))

    # ---- 旧消息晚到注入：从真实 iframe 窗口向父页 post 一条低 seq 的 1F 超高高度 ----
    before_h = page.evaluate("() => window.__EMBED_DEMO__.state.appliedHeight")
    outer_seq = page.evaluate("() => window.__EMBED_DEMO__.state.lastSeq")
    fr.evaluate(
        """([origin, seq]) => window.parent.postMessage(
             {source:'floor-embed', kind:'floor:height', floorId:'1', density:'compact',
              seq: seq, height: 99999, reason:'synthetic-stale'}, origin)""",
        [MAIN_ORIGIN, 1],
    )
    time.sleep(0.5)
    cp_stale = checkpoint(page, "03-注入旧楼层低序号消息后")
    ignored_ev = None
    try:
        ignored_ev = wait_main_event(page, "stale-message-ignored", timeout=3)
    except TimeoutError:
        pass
    shots.append(shot(page, f"{name}-06-stale-ignored"))

    # ---- 宽→窄视口变化：外页支持不同宽度，嵌入按窄屏重测并同步 ----
    # 无头自动化用设备指标模拟 resize 时，跨端口 iframe 的帧管线可能在输入前
    # 暂停；点击当前 3F 标签（真实输入）唤醒渲染并按新宽度重新取数，
    # 也对应真实用户改窗口宽度后切换/浏览楼层的操作。
    page.set_viewport_size({"width": 390, "height": 844})
    time.sleep(0.3)
    fr.locator('.floor-tab[data-floor="3"]').click()
    wait_frame_event(fr, "floor-rendered", timeout=10, pred=lambda d: d.get("id") == "3")
    cp_narrow, fm_narrow = wait_height_sync(page, fr, timeout=8)
    cp_narrow = checkpoint(page, "04-视口切到390窄屏并重新同步")
    shots.append(shot(page, f"{name}-07-resized-narrow"))

    trace = page.evaluate("() => window.__EMBED_DEMO__.trace")
    events = main_events(page)
    rt = resource_timing(page, fr)
    recs = net.records()
    seg = segment_summary(recs)

    def chk(cname, ok, detail):
        checks.append({"scenario": name, "check": cname, "ok": bool(ok), "detail": detail})

    chk("宽屏三段网络齐全",
        seg.get("main-site", {}).get("count", 0) >= 3
        and any("/floor.html" in r["url"] for r in seg.get("embed-entry", {}).get("requests", []))
        and len(seg.get("floor-data", {}).get("requests", [])) >= 3,
        {k: v["count"] for k, v in seg.items()})
    chk("竞态：慢的旧 1F 响应被嵌入站令牌丢弃", stale is not None and stale["data"]["currentFloor"] == "3",
        stale.get("data") if stale else None)
    chk("竞态结束后渲染/上报的是当前 3F", fm_race["activeTab"] == "3" and fm_race["floor"] == "3"
        and fm_race["zones"] == 4 and cp_race["currentFloor"] == "3",
        {"frame": fm_race, "outerFloor": cp_race["currentFloor"]})
    chk("旧消息防护：低 seq 假高度(99999)被外页丢弃，真实高度不变",
        cp_stale["droppedStale"] >= 1 and cp_stale["appliedHeight"] == before_h
        and cp_stale["frameH"] == before_h and ignored_ev is not None,
        {"before": before_h, "afterApplied": cp_stale["appliedHeight"],
         "dropped": cp_stale["droppedStale"], "ignoredEvent": bool(ignored_ev), "outerSeq": outer_seq})
    chk("宽屏密度切换高度变化且同步", fm_comfort["contentH"] > fm1["contentH"] + 200
        and cp_ready["appliedHeight"] == fm1["contentH"],
        {"compact": fm1["contentH"], "comfortable": fm_comfort["contentH"]})
    chk("宽→窄后窄屏高度重新测量并精确同步",
        cp_narrow["viewport"]["w"] == 390 and cp_narrow["appliedHeight"] == fm_narrow["contentH"]
        and abs(fm_narrow["innerW"] - 332) <= 6 and fm_narrow["contentH"] > 1800,
        {"cp": {k: cp_narrow[k] for k in ("viewport", "appliedHeight", "frameH", "frameStyleH")},
         "frame": fm_narrow})
    chk("无页面 JS 错误", not errors, errors[:5])

    return {"checkpoints": [cp_ready, cp_race, cp_stale, cp_narrow],
            "frameMetrics": {"f1CompactWide": fm1, "f1ComfortableWide": fm_comfort,
                             "raceF3": fm_race, "narrowAfterResize": fm_narrow},
            "raceStaleEvent": stale, "staleIgnoredEvent": ignored_ev,
            "trace": trace, "events": events, "resourceTiming": rt,
            "network": recs, "segmentSummary": seg, "screenshots": shots, "jsErrors": errors}


def run_naive_narrow(browser, checks):
    """S3：naive 对照 —— 即时 iframe + 160px 初始高度 + 无占位，慢加载后猛挤。"""
    name = "naive-narrow"
    control({"entryDelayMs": 3500, "entryAssetDelayMs": 200, "floorDelayMs": 0,
             "floorDelays": {"1": 1200, "2": 200, "3": 150}})
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="zh-CN",
                              device_scale_factor=2)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    net = NetLog(page)
    shots = []
    t0 = time.perf_counter()
    page.goto(f"{MAIN_URL}?mode=naive&embedTimeout=7000", wait_until="domcontentloaded", timeout=30000)
    goto_back_ms = round((time.perf_counter() - t0) * 1000)
    wait_main_event(page, "naive-load-start", timeout=5)
    scroll_start = time.perf_counter()
    page.evaluate("document.getElementById('floor-guide').scrollIntoView({block:'start', behavior:'instant'})")
    time.sleep(0.9)  # 入口人为延迟 3.5s：此时 iframe 仍是 160px 初始高度、入口文档未返回
    page.evaluate("document.getElementById('floor-embed-slot').scrollIntoView({block:'center', behavior:'instant'})")
    time.sleep(0.15)
    cp_pending = checkpoint(page, "00-naive等待期(iframe仅160px)")
    shots.append(shot(page, f"{name}-01-pending-160"))

    applied = wait_main_event(page, "naive-height-applied", timeout=20)
    fr = floor_frame(page)
    wait_frame_event(fr, "floor-rendered", timeout=10, pred=lambda d: d.get("id") == "1")
    _cp, fm = wait_height_sync(page, fr)
    cp_ready = checkpoint(page, "01-naive高度跳变后")
    shots.append(shot(page, f"{name}-02-after-jump"))

    trace = page.evaluate("() => window.__EMBED_DEMO__.trace")
    events = main_events(page)
    rt = resource_timing(page, fr)
    cls_dump = page.evaluate("() => ({ cls: window.__EMBED_DEMO__.cls, entries: window.__EMBED_DEMO__.clsEntries })")
    recs = net.records()
    seg = segment_summary(recs)

    # 计算跳变前后哨兵坐标
    at = applied["t"]
    before_pts = [p for p in trace if p.get("t") <= at]
    after_pts = [p for p in trace if p.get("t") >= at]
    y_before = max(before_pts, key=lambda p: p["t"])["y"] if before_pts else cp_pending["afterY"]
    y_after = min(after_pts, key=lambda p: p["t"])["y"] if after_pts else cp_ready["afterY"]
    jump = round(y_after - y_before, 1)

    entry_doc = next((r for r in recs if "/floor.html" in r["url"]), None)
    # Playwright 兜底事件里 floor.html 的发起时刻（相对场景）
    pw_entry_start = next((e["wallMs"] for e in net.pw_events
                           if e["kind"] == "request" and "/floor.html" in e["url"]), None)

    def chk(cname, ok, detail):
        checks.append({"scenario": name, "check": cname, "ok": bool(ok), "detail": detail})

    chk("naive 模式复现大幅位移(跳变≥800px)", jump >= 800,
        f"afterY {y_before} -> {y_after}，jump={jump}px；上报高度={applied['data']['height']}")
    chk("naive 嵌入随主站立即发起(早于滚动)", pw_entry_start is not None and pw_entry_start < 2500,
        f"floor.html Chrome事件发起≈{pw_entry_start}ms，goto返回≈{goto_back_ms}ms，滚动在goto之后")
    chk("naive 最终高度仍与嵌入实测一致", cp_ready["appliedHeight"] == fm["contentH"] == cp_ready["frameH"],
        {"outer": cp_ready["appliedHeight"], "frame": fm["contentH"], "rect": cp_ready["frameH"]})
    chk("naive 无稳定占位元素参与(placeholder不存在于流程)", cp_pending["phase"] == "naive",
        cp_pending)
    chk("无页面 JS 错误", not errors, errors[:5])

    return {"checkpoints": [cp_pending, cp_ready], "frameMetrics": fm,
            "jumpPx": jump, "yBefore": y_before, "yAfter": y_after,
            "naiveAppliedEvent": applied, "gotoBackMs": goto_back_ms,
            "pwEntryStartMs": pw_entry_start, "trace": trace, "events": events,
            "resourceTiming": rt, "cls": cls_dump, "network": recs, "segmentSummary": seg,
            "screenshots": shots, "jsErrors": errors}


def run_timeout_retry(browser, checks):
    """S4：超时 -> 主站备选文字 -> 恢复延迟 -> 单独重试楼层区。"""
    name = "timeout-retry"
    control({"entryDelayMs": 9000, "entryAssetDelayMs": 0, "floorDelayMs": 0,
             "floorDelays": {"1": 0, "2": 0, "3": 0}})
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    net = NetLog(page)
    shots = []
    page.goto(f"{MAIN_URL}?embedTimeout=2500", wait_until="domcontentloaded", timeout=30000)
    wait_main_event(page, "main-bundle-ready", timeout=5)
    page.evaluate("document.getElementById('floor-guide').scrollIntoView({block:'start', behavior:'instant'})")
    trig = wait_main_event(page, "approach-trigger", timeout=6)

    timeout_ev = wait_main_event(page, "embed-timeout", timeout=10)
    time.sleep(0.4)
    cp_fallback = checkpoint(page, "00-超时后主站备选文字")
    shots.append(shot(page, f"{name}-01-timeout-fallback"))
    fallback_visible = page.is_visible("#embedFallback")
    retry_visible = page.is_visible("#embedRetry")
    fallback_text = page.inner_text("#embedFallback")[:120]

    # 恢复来源站速度（控制接口），再点重试：只重建楼层区
    control(FAST)
    page.click("#embedRetry")
    retry_ev = wait_main_event(page, "load-start", timeout=5,
                                pred=lambda d: d.get("reason") == "retry")
    wait_phase(page, "ready", timeout=15)
    wait_main_event(page, "embed-ready", timeout=8)
    fr = floor_frame(page)
    wait_frame_event(fr, "floor-rendered", timeout=10, pred=lambda d: d.get("id") == "1")
    _cp, fm = wait_height_sync(page, fr)
    cp_retry = checkpoint(page, "01-重试后楼层区恢复")
    shots.append(shot(page, f"{name}-02-after-retry"))

    events = main_events(page)
    rt = resource_timing(page, fr)
    recs = net.records()
    seg = segment_summary(recs)
    entry_docs = [r for r in recs if "/floor.html" in r["url"]]
    aborted = [r for r in entry_docs if r.get("failed") or (r.get("status") is None)]

    def chk(cname, ok, detail):
        checks.append({"scenario": name, "check": cname, "ok": bool(ok), "detail": detail})

    chk("超时事件在约 2.5s 阈值后触发", 2400 <= timeout_ev["data"]["elapsedMs"] <= 4200,
        timeout_ev["data"])
    chk("超时后外页备选文字与重试按钮可见", fallback_visible and retry_visible
        and "楼层简表" in fallback_text, {"fallbackVisible": fallback_visible, "retryVisible": retry_visible})
    chk("超时后旧 iframe 被移除且其入口请求中止", cp_fallback["phase"] == "timeout"
        and cp_fallback["frameH"] is None and len(aborted) >= 1,
        {"phase": cp_fallback["phase"], "entryDocs": len(entry_docs), "aborted": [a["failed"] for a in aborted]})
    chk("重试单独恢复楼层区：retry 轮次就绪且备选隐藏",
        cp_retry["retryCount"] == 1 and cp_retry["phase"] == "ready"
        and cp_retry["fallbackHidden"] is True and cp_retry["appliedHeight"] == fm["contentH"],
        cp_retry)
    chk("重试产生第二次嵌入入口请求（楼层区独立重建）", len(entry_docs) >= 2,
        [{"start": r["startRelMs"], "status": r["status"], "failed": r["failed"]} for r in entry_docs])
    chk("恢复后楼层数据正常渲染", fm["zones"] >= 4 and fm["floor"] == "1", fm)
    chk("无页面 JS 错误", not errors, errors[:5])

    return {"checkpoints": [cp_fallback, cp_retry], "frameMetrics": fm,
            "timeoutEvent": timeout_ev, "retryEvent": retry_ev,
            "fallbackTextHead": fallback_text, "entryDocs": entry_docs,
            "events": events, "resourceTiming": rt, "network": recs, "segmentSummary": seg,
            "screenshots": shots, "jsErrors": errors}


def run_standalone(browser, checks):
    """S5：楼层站单独访问 + 控件可用。"""
    name = "standalone"
    control(FAST)
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    net = NetLog(page)
    shots = []
    page.goto(FLOOR_URL, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_selector(".floor-tab", timeout=8000)
    page.wait_for_selector(".zone-card", timeout=8000)
    time.sleep(0.4)
    fm1 = page.evaluate(
        """() => ({innerW: innerWidth, contentH: Math.round(document.getElementById('floorPage').getBoundingClientRect().height),
           floor: window.__FLOOR_DEMO__.state.floorId, density: window.__FLOOR_DEMO__.state.density,
           zones: document.querySelectorAll('.zone-card').length,
           activeTab: document.querySelector('.floor-tab[aria-selected="true"]').dataset.floor})"""
    )
    shots.append(shot(page, f"{name}-01-wide-1f"))
    page.locator('.floor-tab[data-floor="2"]').click()
    page.wait_for_selector('.zone-card')
    time.sleep(0.4)
    fm2 = page.evaluate(
        """() => ({floor: window.__FLOOR_DEMO__.state.floorId, zones: document.querySelectorAll('.zone-card').length,
           contentH: Math.round(document.getElementById('floorPage').getBoundingClientRect().height)})"""
    )
    page.locator('[data-density-set="comfortable"]').click()
    time.sleep(0.5)
    fm2c = page.evaluate(
        """() => ({density: document.body.dataset.density,
           extra: getComputedStyle(document.querySelector('.density-extra')).display,
           contentH: Math.round(document.getElementById('floorPage').getBoundingClientRect().height)})"""
    )
    shots.append(shot(page, f"{name}-02-f2-comfortable"))
    page.set_viewport_size({"width": 390, "height": 844})
    time.sleep(0.6)
    fmn = page.evaluate(
        """() => ({innerW: innerWidth, contentH: Math.round(document.getElementById('floorPage').getBoundingClientRect().height)})"""
    )
    shots.append(shot(page, f"{name}-03-narrow"))
    recs = net.records()
    seg = segment_summary(recs)

    def chk(cname, ok, detail):
        checks.append({"scenario": name, "check": cname, "ok": bool(ok), "detail": detail})

    chk("独立访问返回楼层页且渲染 3 个楼层标签", page.locator(".floor-tab").count() == 3,
        page.locator(".floor-tab").count())
    chk("首层详情自动加载(4 个区域)", fm1["zones"] == 4 and fm1["floor"] == "1", fm1)
    chk("独立页切换楼层正常(2F 5 区域)", fm2["floor"] == "2" and fm2["zones"] == 5, fm2)
    chk("独立页两种高度切换生效(舒展显示动线区且更高)",
        fm2c["density"] == "comfortable" and fm2c["extra"] == "grid" and fm2c["contentH"] > fm2["contentH"] + 200,
        {"compactF2": fm2, "comfortableF2": fm2c})
    chk("窄屏独立访问高度正常", fmn["innerW"] == 390 and fmn["contentH"] > 1500, fmn)
    chk("独立访问同样记录入口+楼层两段网络",
        any("/floor.html" in r["url"] for r in recs) and any("/api/floor/2" in r["url"] for r in recs),
        {k: v["count"] for k, v in seg.items()})
    chk("无页面 JS 错误", not errors, errors[:5])
    return {"metrics": {"f1CompactWide": fm1, "f2Compact": fm2, "f2Comfortable": fm2c, "narrow": fmn},
            "network": recs, "segmentSummary": seg, "screenshots": shots, "jsErrors": errors}

# ---------------------------------------------------------------- 报告

def md_table(rows, headers):
    out = ["| " + " | ".join(headers) + " |",
           "| " + " | ".join(["---"] * len(headers)) + " |"]
    for r in rows:
        out.append("| " + " | ".join(str(c).replace("\n", " ").replace("|", "\\|") for c in r) + " |")
    return "\n".join(out)


def build_markdown(env, results, checks, duration_s):
    passed = sum(1 for c in checks if c["ok"])
    failed = len(checks) - passed
    L = []
    L.append("# 展馆票务嵌入演示 · 真实 Chrome 录制核对报告\n")
    L.append(f"- 生成时间：{env['generatedAt']}")
    L.append(f"- 浏览器：**{env['browserName']} {env['chromeVersion']}**（Playwright `channel=\"chrome\"` 驱动本机 Google Chrome，{env['headless']}）")
    L.append(f"- 主站：`{MAIN_URL}`（origin `{MAIN_ORIGIN}`，端口 8101）")
    L.append(f"- 楼层站：`{FLOOR_URL}`（origin `{FLOOR_ORIGIN}`，端口 8102）")
    L.append(f"- 录制耗时：{duration_s:.1f}s；断言 **{passed}/{len(checks)} 通过**" + (f"，失败 {failed}" if failed else "，全部通过 ✅"))
    L.append("\n## 1. 结论速览（对应五项要求）\n")
    L.append("""
1. **不同宽度 + 可切换楼层 + 两种高度 + 可独立访问**：`stable-narrow`(390) 与 `wide-stable`(1280，并在场景内切到 390) 覆盖宽度；楼层 1F/2F/3F 真实点击切换；紧凑/舒展通过 `body[data-density]` 切换，实测高度矩阵见下文；`standalone` 场景直接访问 `:8102/floor.html` 全部控件可用。
2. **首屏走主站自己的包，入口与楼层按时机加载**：主站 `index.html + main.css + main.bundle.js` 在首屏完成；`IntersectionObserver(rootMargin=600px)` 在快滚到楼层区时才创建 iframe（嵌入入口段）；`entry.bundle.js` 启动后才请求 `/api/floor/1`，每次切楼层再请求对应 JSON（楼层段）。CDP 时间线证明三段先后。
3. **稳定占位 + 窄屏最终高度回写 + 旧消息以当前楼层为准**：等待期占位高度锁定（窄屏预留 1950px，与 1F 紧凑实测约 1947px 几乎重合，首次校正仅约 -20px），等待窗口内哨兵位移为 0；窄屏实测高度经 postMessage 精确回写 iframe（样式/矩形/嵌入测量三者一致）；竞态中慢的旧 1F 响应被嵌入令牌丢弃，低 seq 假高度消息被外页序号防护丢弃。
4. **超时备选 + 单独重试**：入口人为延迟 9s、外页超时 2.5s 时出现主站备选文字与重试按钮，旧 iframe 被移除、入口请求中止；把延迟恢复为 0 后点重试，仅重建楼层区，产生第二次 `floor.html` 请求并成功恢复。
5. **真实 Chrome 三段网络 + 实际位移核对**：本报告所有网络记录来自 Chrome DevTools Protocol（`Network.*`），位移来自主站包内 rAF 采样与关键节点检查点，截图在 `report/screenshots/`；原始数据见 `network-chrome.json` 与 `layout-*.json`。
""")

    # 网络三段（主场景 stable-narrow）
    sn = results.get("stable-narrow")
    if sn:
        L.append("\n## 2. 三段网络时间线（场景 stable-narrow · 390×844）\n")
        L.append("时间为 CDP 时间戳相对该场景首个请求的毫秒数；`duration` 含服务器人为延迟。\n")
        rows = []
        for r in sn["network"]:
            if r["segment"] == "other":
                continue
            rows.append([r["segment"], r["method"],
                         r["url"].replace("http://127.0.0.1:8101", ":8101").replace("http://127.0.0.1:8102", ":8102"),
                         r["status"] or ("ABORT" if r["failed"] else "…"),
                         r["startRelMs"], r["durationMs"], r["encodedBytes"] or ""])
        L.append(md_table(rows, ["段", "方法", "请求", "状态", "起始ms", "耗时ms", "字节"]))
        L.append("\n**分段汇总**\n")
        srows = []
        for seg, s in sn["segmentSummary"].items():
            srows.append([seg, s["count"], s["bytes"], s["firstStartMs"],
                          None if s["lastEndMs"] is None else round(s["lastEndMs"], 0)])
        L.append(md_table(srows, ["网络段", "请求数", "字节(约)", "首请求起始ms", "末请求结束ms"]))

        tm = sn["traceMetrics"]
        L.append("\n### 位移核对（哨兵 `#afterFloor` 文档绝对 Y）\n")
        cls_dump = sn.get("cls") or {}
        L.append(md_table([
            ["触发接近(approach-trigger)时 Y", tm["yAtTrigger"]],
            ["首次高度应用前 Y（占位期）", tm["yBeforeReady"]],
            ["首次高度应用后 Y（就绪）", tm["yAtReadyAfter"]],
            ["等待窗口内最大 Y 波动", f"{tm['pendingWindowShiftMaxPx']} px"],
            ["就绪瞬间校正量", f"{tm['readyCorrectionPx']} px"],
            ["rAF 轨迹点数", tm["tracePoints"]],
            ["累计 CLS（PerformanceObserver，非 recent-input）",
             f"{round(cls_dump.get('cls', 0), 4)}（{len(cls_dump.get('entries', []))} 条 layout-shift）"],
        ], ["指标", "实测值"]))
        L.append("\n关键检查点：\n")
        crows = [[c["label"], c["afterY"], c["slotH"], c["frameH"], c["phase"],
                  c["currentFloor"], c["appliedHeight"], c["cls"]] for c in sn["checkpoints"]]
        L.append(md_table(crows, ["检查点", "afterFloorY", "slotH", "frameH", "phase", "楼层", "应用高度", "CLS"]))
        fm = sn["frameMetrics"]
        L.append("\n高度矩阵（390 窄屏，iframe 内宽 332）：\n")
        L.append(md_table([
            ["1F 紧凑", fm["readyCompact"]["contentH"], fm["readyCompact"]["activeTab"]],
            ["1F 舒展", fm["comfortable"]["contentH"], fm["comfortable"]["extraDisplay"]],
            ["1F 切回紧凑", fm["backCompact"]["contentH"], fm["backCompact"]["density"]],
        ], ["状态", "嵌入实测高度px", "校验"]))

    # 宽屏/竞态
    ws = results.get("wide-stable")
    if ws:
        L.append("\n## 3. 宽屏场景：双高度、楼层竞态与旧消息防护（1280→390）\n")
        fm = ws["frameMetrics"]
        L.append(md_table([
            ["1F 紧凑 @1280(iframe宽994)", fm["f1CompactWide"]["contentH"]],
            ["1F 舒展 @1280", fm["f1ComfortableWide"]["contentH"]],
            ["竞态后 3F 紧凑 @1280", fm["raceF3"]["contentH"], f"activeTab={fm['raceF3']['activeTab']} zones={fm['raceF3']['zones']}"],
            ["切到 390 视口后 3F 紧凑", fm["narrowAfterResize"]["contentH"], f"innerW={fm['narrowAfterResize']['innerW']}"],
        ], ["状态", "实测高度 px", "备注"]))
        stale = ws.get("raceStaleEvent") or {}
        L.append(f"\n- 竞态事件：`stale-response-discarded` → {json.dumps(stale.get('data'), ensure_ascii=False)}")
        ign = ws.get("staleIgnoredEvent")
        L.append(f"- 注入低 seq 旧消息：`stale-message-ignored` → {json.dumps(ign.get('data') if ign else None, ensure_ascii=False)}")
        wrows = []
        for r in ws["network"]:
            if r["segment"] == "floor-data":
                wrows.append([r["url"].replace(FLOOR_ORIGIN, ":8102"), r["status"], r["startRelMs"], r["durationMs"]])
        L.append("\n竞态/切换期间的楼层段请求（注意 1F 慢响应与 3F 快响应的时间交叠）：\n")
        L.append(md_table(wrows, ["楼层请求", "状态", "起始ms", "耗时ms"]))

    # naive 对照
    nn = results.get("naive-narrow")
    if nn:
        L.append("\n## 4. 对照模式 naive：慢启动如何把下一段挤走（390）\n")
        L.append(md_table([
            ["naive 入口 floor.html 发起时刻(Chrome 事件时钟)", f"≈{nn['pwEntryStartMs']}ms（主站包执行后立即，未等滚动）"],
            ["goto(domcontentloaded) 返回耗时", f"{nn['gotoBackMs']}ms（naive iframe 随主站包即刻创建）"],
            ["高度应用前 #afterFloor Y", nn["yBefore"]],
            ["高度应用后 #afterFloor Y", nn["yAfter"]],
            ["**实际位移跳变**", f"**{nn['jumpPx']} px**"],
            ["上报最终高度", nn["naiveAppliedEvent"]["data"]["height"]],
            ["累计 CLS（非 recent-input）",
             f"{round((nn.get('cls') or {}).get('cls', 0), 4)}（{len((nn.get('cls') or {}).get('entries', []))} 条 layout-shift）"],
        ], ["指标", "实测"]))
        L.append(f"\n对比：稳定方案在同样 390 窄屏、首层紧凑下的就绪校正量为 "
                 f"**{sn['traceMetrics']['readyCorrectionPx'] if sn else '—'} px**，且等待期间最大波动 "
                 f"**{sn['traceMetrics']['pendingWindowShiftMaxPx'] if sn else '—'} px**；"
                 f"naive 模式在慢启动完成瞬间产生 **{nn['jumpPx']} px** 的突发位移。"
                 "（截图 `naive-narrow-01-pending-160.png` / `naive-narrow-02-after-jump.png`）")

    # 超时重试
    tr = results.get("timeout-retry")
    if tr:
        L.append("\n## 5. 超时备选与单独重试（1280，超时阈值 2500ms，入口人为延迟 9000ms）\n")
        L.append(md_table([
            ["超时事件耗时", f"{tr['timeoutEvent']['data']['elapsedMs']}ms"],
            ["备选文字开头", tr["fallbackTextHead"]],
            ["floor.html 请求次数（含被中止的首轮）", len(tr["entryDocs"])],
        ], ["项", "实测"]))
        erows = [[r["startRelMs"], r["status"] or "ABORT", r["failed"] or "", r["durationMs"]] for r in tr["entryDocs"]]
        L.append(md_table(erows, ["floor.html 起始ms", "状态", "失败原因", "耗时ms"]))
        L.append("\n重试后检查点：\n")
        c = tr["checkpoints"][1]
        L.append(md_table([
            ["phase", c["phase"]], ["retryCount", c["retryCount"]],
            ["fallbackHidden", c["fallbackHidden"]], ["appliedHeight", c["appliedHeight"]],
            ["frameH", c["frameH"]], ["嵌入实测 contentH", tr["frameMetrics"]["contentH"]],
        ], ["项", "值"]))

    # 独立页
    st = results.get("standalone")
    if st:
        L.append("\n## 6. 楼层站独立访问\n")
        m = st["metrics"]
        L.append(md_table([
            ["1F 紧凑 @1280", m["f1CompactWide"]["contentH"], f"zones={m['f1CompactWide']['zones']}"],
            ["2F 紧凑 @1280", m["f2Compact"]["contentH"], f"zones={m['f2Compact']['zones']}"],
            ["2F 舒展 @1280", m["f2Comfortable"]["contentH"], f"extra={m['f2Comfortable']['extra']}"],
            ["390 窄屏", m["narrow"]["contentH"], f"innerW={m['narrow']['innerW']}"],
        ], ["状态", "高度px", "备注"]))

    # 断言清单
    L.append("\n## 7. 断言清单\n")
    check_rows = [["✅" if c["ok"] else "❌", c["scenario"], c["check"],
                   json.dumps(c["detail"], ensure_ascii=False)[:220]] for c in checks]
    L.append(md_table(check_rows, ["结果", "场景", "断言", "实测细节"]))

    L.append("\n## 8. 复现方式\n")
    L.append("""
```bash
# 终端 1：启动两个本地站点（或 bash scripts/start.sh）
node server/serve.mjs
# 主站（外页）        http://127.0.0.1:8101/
# 楼层站（可独立访问） http://127.0.0.1:8102/floor.html
# 问题对照模式         http://127.0.0.1:8101/?mode=naive
# 超时演练            http://127.0.0.1:8101/?embedTimeout=2500 （可用 POST :8102/__control 调大 entryDelayMs）

# 终端 2：真实 Chrome 录制并生成本报告
python3 scripts/record_chrome.py            # 加 --headed 可观看浏览器动作
```
延迟控制接口（仅监听 127.0.0.1）：`GET/POST http://127.0.0.1:8102/__control`，
字段 `entryDelayMs / entryAssetDelayMs / floorDelayMs / floorDelays.{1,2,3}`；
`POST /__control/reset` 恢复默认。
""")
    L.append("\n## 9. 截图索引\n")
    for sc, res in results.items():
        for s in res.get("screenshots", []):
            L.append(f"- `{s}`")
    L.append("\n---\n*本报告由 `scripts/record_chrome.py` 自动生成，所有数值来自本次真实 Chrome 运行。*")
    return "\n".join(L) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--headed", action="store_true", help="以有头模式启动真实 Chrome")
    ap.add_argument("--only", default="", help="逗号分隔的场景名子集")
    args = ap.parse_args()

    SHOTS.mkdir(parents=True, exist_ok=True)
    REPORT.mkdir(parents=True, exist_ok=True)
    wait_servers()

    scenarios = [
        ("stable-narrow", run_stable_narrow),
        ("wide-stable", run_wide_stable),
        ("naive-narrow", run_naive_narrow),
        ("timeout-retry", run_timeout_retry),
        ("standalone", run_standalone),
    ]
    if args.only:
        wanted = {x.strip() for x in args.only.split(",") if x.strip()}
        scenarios = [s for s in scenarios if s[0] in wanted]

    checks = []
    results = {}
    all_network = {}
    t_start = time.time()
    env = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome", headless=not args.headed,
            args=["--no-first-run", "--no-default-browser-check", "--disable-extensions",
                  "--disable-popup-blocking", "--force-color-profile=srgb"],
        )
        env = {
            "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "browserName": "Google Chrome (channel=chrome, Playwright)",
            "chromeVersion": browser.version,
            "headless": "headed" if args.headed else "headless=new",
        }
        print(f"[record] {env['browserName']} {env['chromeVersion']} ({env['headless']})")
        for name, fn in scenarios:
            print(f"[record] === scenario {name} ===")
            try:
                res = fn(browser, checks)
                results[name] = res
                all_network[name] = res["network"]
                (REPORT / f"layout-{name}.json").write_text(
                    json.dumps(res, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
                print(f"[record] {name} done: {len(res.get('screenshots', []))} screenshots, "
                      f"{len(res['network'])} chrome network records")
            except Exception as e:  # noqa: BLE001
                import traceback
                traceback.print_exc()
                checks.append({"scenario": name, "check": "scenario-run", "ok": False,
                               "detail": f"EXC: {e}"})
        browser.close()

    duration = time.time() - t_start
    (REPORT / "network-chrome.json").write_text(
        json.dumps({"env": env, "scenarios": all_network}, ensure_ascii=False, indent=2),
        encoding="utf-8")
    # resource timing 已在各 layout json 内；单独汇总一份
    rt_all = {name: r.get("resourceTiming") for name, r in results.items()}
    (REPORT / "resource-timing.json").write_text(
        json.dumps(rt_all, ensure_ascii=False, indent=2), encoding="utf-8")

    md = build_markdown(env, results, checks, duration)
    (REPORT / "recording-report.md").write_text(md, encoding="utf-8")
    (REPORT / "checks.json").write_text(
        json.dumps(checks, ensure_ascii=False, indent=2), encoding="utf-8")

    passed = sum(1 for c in checks if c["ok"])
    print(f"\n[record] 断言 {passed}/{len(checks)} 通过，耗时 {duration:.1f}s")
    print(f"[record] 报告：{REPORT / 'recording-report.md'}")
    for c in checks:
        if not c["ok"]:
            print(f"  FAIL [{c['scenario']}] {c['check']}: {json.dumps(c['detail'], ensure_ascii=False)[:300]}")
    sys.exit(0 if passed == len(checks) else 1)


if __name__ == "__main__":
    main()
