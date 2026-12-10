#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
run_tests.py —— 在真实浏览器（Playwright/Chromium）中对比 naive 与 fixed 两个产物。

场景：
  1 deeplink_hash   直接以 #fig-5 冷启动（慢图+晚到字体全程复现）
  2 deeplink_query  以 ?target=fig-5 外部参数直达（仅 fixed 预期正确）
  3 user_scroll     资源加载途中用户主动滚动，之后不得被强行拉回
  4 history_back    目录跳图后后退，核对该历史条目记录的位置
  5 zoom_lazy       普通跳转不请求 zoom.js，点击图例才按需加载

每个场景输出：原始探针 JSON、三张时刻截图（初始/中途/稳定后）。
运行：python3 -I tools/run_tests.py [--headed] [--browser chromium|firefox|webkit]
"""
from __future__ import annotations

import argparse
import json
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
REPORTS = ROOT / "reports"
VARIANTS = ("naive", "fixed")
WAIT_SETTLE_MS = 7800   # 最慢资源 5.8s + 余量
WAIT_MID_MS = 3600      # 晚到字体 3.5s 刚生效、部分图已到达
TARGET = "fig-5"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_server(port: int, timeout: float = 8.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("server did not start")


def probe_data(page) -> dict:
    return page.evaluate("() => window.__PROBE__.getData()")


def latest_sample(data: dict) -> dict | None:
    return data["samples"][-1] if data["samples"] else None


def shot(page, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(path), full_page=False)


class Suite:
    def __init__(self, browser_name: str, headed: bool, port: int, out_dir: Path):
        self.pw = sync_playwright().start()
        launcher = getattr(self.pw, browser_name)
        self.browser = launcher.launch(headless=not headed)
        self.base = f"http://127.0.0.1:{port}"
        self.out = out_dir
        self.results: list[dict] = []

    def close(self):
        self.browser.close()
        self.pw.stop()

    def fresh_page(self):
        ctx = self.browser.new_context(viewport={"width": 1280, "height": 800})
        page = ctx.new_page()
        return ctx, page

    def save(self, scenario: str, variant: str, data: dict, screenshots: list[str]):
        d = self.out / scenario / variant
        d.mkdir(parents=True, exist_ok=True)
        (d / "probe.json").write_text(
            json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        rec = {
            "scenario": scenario, "variant": variant,
            "cls": data["cls"], "clsEntries": data["clsEntries"],
            "final": latest_sample(data),
            "resources": data["resources"],
            "scrollCauses": self._cause_counts(data),
            "marks": data["marks"],
            "screenshots": screenshots,
        }
        self.results.append(rec)

    @staticmethod
    def _cause_counts(data: dict) -> dict:
        out: dict[str, int] = {}
        for s in data["scrolls"]:
            out[s["cause"]] = out.get(s["cause"], 0) + 1
        return out


# --------------------------------------------------------------------------- #
# 场景 1/2：冷启动深链
# --------------------------------------------------------------------------- #
def scenario_deeplink(suite: Suite, scenario: str, url_path: str):
    for variant in VARIANTS:
        ctx, page = suite.fresh_page()
        url = f"{suite.base}/{variant}/{url_path}"
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_timeout(700)
        shot(page, suite.out / scenario / variant / "01-initial.png")
        page.wait_for_timeout(WAIT_MID_MS - 700)
        shot(page, suite.out / scenario / variant / "02-midload.png")
        page.wait_for_timeout(WAIT_SETTLE_MS - WAIT_MID_MS)
        shot(page, suite.out / scenario / variant / "03-settled.png")
        data = probe_data(page)
        suite.save(scenario, variant, data,
                   ["01-initial.png", "02-midload.png", "03-settled.png"])
        ctx.close()


# --------------------------------------------------------------------------- #
# 场景 3：用户主动滚动后不得拉回
# --------------------------------------------------------------------------- #
def scenario_user_scroll(suite: Suite):
    scenario = "user_scroll"
    for variant in VARIANTS:
        ctx, page = suite.fresh_page()
        page.goto(f"{suite.base}/{variant}/#{TARGET}", wait_until="domcontentloaded")
        page.wait_for_timeout(1200)          # 锚点已初步落位
        before = page.evaluate("() => window.scrollY")
        page.mouse.move(640, 400)
        page.mouse.wheel(0, 420)            # 用户主动滚走
        page.wait_for_timeout(350)
        after_wheel = page.evaluate("() => window.scrollY")
        shot(page, suite.out / scenario / variant / "01-after-wheel.png")
        page.wait_for_timeout(5200)         # 让慢图/字体继续到达
        after_settle = page.evaluate("() => window.scrollY")
        shot(page, suite.out / scenario / variant / "02-settled.png")
        data = probe_data(page)
        data["_userScroll"] = {
            "before": round(before),
            "afterWheel": round(after_wheel),
            "afterSettle": round(after_settle),
            "netKept": round(after_settle - after_wheel),
        }
        suite.save(scenario, variant, data,
                   ["01-after-wheel.png", "02-settled.png"])
        ctx.close()


# --------------------------------------------------------------------------- #
# 场景 4：目录跳图后后退，核对历史位置
# --------------------------------------------------------------------------- #
def scenario_history(suite: Suite):
    scenario = "history_back"
    for variant in VARIANTS:
        ctx, page = suite.fresh_page()
        # 先深链到图 5，等资源稳定，记录离开前位置；再从目录点到图 2，然后后退
        page.goto(f"{suite.base}/{variant}/#{TARGET}", wait_until="domcontentloaded")
        page.wait_for_timeout(WAIT_SETTLE_MS)
        pos_fig5 = page.evaluate("() => window.scrollY")
        shot(page, suite.out / scenario / variant / "01-fig5.png")

        page.click('nav.toc a[href="#fig-2"]')
        page.wait_for_timeout(1800)
        pos_fig2 = page.evaluate("() => window.scrollY")
        shot(page, suite.out / scenario / variant / "02-fig2.png")

        page.go_back()
        page.wait_for_timeout(1800)
        restored = page.evaluate("() => window.scrollY")
        page.wait_for_timeout(2500)         # 观察后退后是否又被资源事件推走
        restored_late = page.evaluate("() => window.scrollY")
        shot(page, suite.out / scenario / variant / "03-after-back.png")

        data = probe_data(page)
        data["_history"] = {
            "fig5Pos": round(pos_fig5),
            "fig2Pos": round(pos_fig2),
            "restored": round(restored),
            "restoredLate": round(restored_late),
            "errorVsFig5": round(restored - pos_fig5),
            "lateDrift": round(restored_late - restored),
        }
        suite.save(scenario, variant, data,
                   ["01-fig5.png", "02-fig2.png", "03-after-back.png"])
        ctx.close()


# --------------------------------------------------------------------------- #
# 场景 5：放大模块懒加载
# --------------------------------------------------------------------------- #
def scenario_zoom(suite: Suite):
    scenario = "zoom_lazy"
    for variant in VARIANTS:
        ctx, page = suite.fresh_page()
        page.goto(f"{suite.base}/{variant}/#{TARGET}", wait_until="domcontentloaded")
        page.wait_for_timeout(3000)
        before = page.evaluate(
            "() => performance.getEntriesByType('resource')"
            ".filter(e => e.name.includes('zoom.js')).length")
        # 点击目标图，触发懒加载（zoom.js 自身还有 0.9s 服务器延迟）
        page.click(f"#{TARGET} img")
        page.wait_for_timeout(2200)
        after = page.evaluate(
            "() => performance.getEntriesByType('resource')"
            ".filter(e => e.name.includes('zoom.js')).length")
        overlay_visible = page.evaluate(
            "() => {\n"
            "  const cand = Array.from(document.querySelectorAll('body > div'))\n"
            "    .find(d => getComputedStyle(d).position === 'fixed' &&\n"
            "               d.querySelector('img') && !d.classList.contains('anchor-line'));\n"
            "  return cand ? getComputedStyle(cand).display === 'flex' : false;\n"
            "}")
        shot(page, suite.out / scenario / variant / "01-zoom-open.png")
        data = probe_data(page)
        data["_zoom"] = {"requestsBeforeClick": before,
                         "requestsAfterClick": after,
                         "overlayVisible": overlay_visible}
        suite.save(scenario, variant, data, ["01-zoom-open.png"])
        ctx.close()


# --------------------------------------------------------------------------- #
# 场景 6：naive 打开浏览器内置 scroll anchoring（?sa=1）的兜底对照
# --------------------------------------------------------------------------- #
def scenario_scroll_anchor(suite: Suite):
    scenario = "scroll_anchor_sa1"
    # 只有 naive 有此开关；fixed 列留空，报告中作为浏览器原生能力的参照
    ctx, page = suite.fresh_page()
    page.goto(f"{suite.base}/naive/?sa=1#fig-5", wait_until="domcontentloaded")
    page.wait_for_timeout(700)
    shot(page, suite.out / scenario / "naive" / "01-initial.png")
    page.wait_for_timeout(WAIT_MID_MS - 700)
    shot(page, suite.out / scenario / "naive" / "02-midload.png")
    page.wait_for_timeout(WAIT_SETTLE_MS - WAIT_MID_MS)
    shot(page, suite.out / scenario / "naive" / "03-settled.png")
    data = probe_data(page)
    suite.save(scenario, "naive", data,
               ["01-initial.png", "02-midload.png", "03-settled.png"])
    ctx.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--headed", action="store_true")
    ap.add_argument("--browser", default="chromium",
                    choices=("chromium", "firefox", "webkit"))
    ap.add_argument("--keep-server", action="store_true",
                    help="测试结束后不自动停止服务器（便于手动复查）")
    args = ap.parse_args()

    if not DIST.exists():
        print("dist/ 不存在，请先运行：python3 tools/build.py", file=sys.stderr)
        return 1

    port = free_port()
    server = subprocess.Popen(
        [sys.executable, "-I", str(ROOT / "tools/serve.py"),
         "--port", str(port)],
        cwd=str(ROOT),
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    try:
        wait_server(port)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        out_dir = REPORTS / f"run-{stamp}"
        out_dir.mkdir(parents=True)

        suite = Suite(args.browser, args.headed, port, out_dir)
        try:
            print("== 场景 1：hash 深链冷启动 ==")
            scenario_deeplink(suite, "deeplink_hash", f"#{TARGET}")
            print("== 场景 2：?target= 查询参数直达 ==")
            scenario_deeplink(suite, "deeplink_query", f"?target={TARGET}")
            print("== 场景 3：用户主动滚动保护 ==")
            scenario_user_scroll(suite)
            print("== 场景 4：历史后退位置核对 ==")
            scenario_history(suite)
            print("== 场景 5：放大模块懒加载 ==")
            scenario_zoom(suite)
            print("== 场景 6：浏览器内置 scroll anchoring 对照（?sa=1） ==")
            scenario_scroll_anchor(suite)
        finally:
            suite.close()

        (out_dir / "summary.json").write_text(
            json.dumps(suite.results, ensure_ascii=False, indent=2),
            encoding="utf-8")
        print(f"\n原始数据与截图：{out_dir}")

        # 生成 HTML 对照报告
        from report import build_report
        report_path = build_report(out_dir)
        print(f"对照报告：{report_path}")
        if args.keep_server:
            print(f"服务器仍在运行：http://127.0.0.1:{port} （Ctrl-C 结束）")
            server.wait()
    finally:
        if not args.keep_server:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
