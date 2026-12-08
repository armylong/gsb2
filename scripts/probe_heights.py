#!/usr/bin/env python3
"""开发探针：用真实 Chrome 跑主站稳定嵌入流程，实测 宽度×楼层×密度 的高度矩阵。
用法: python3 scripts/probe_heights.py
"""
import json
import time
import urllib.request

from playwright.sync_api import sync_playwright

FLOOR = "http://127.0.0.1:8102"
MAIN = "http://127.0.0.1:8101"


def control(patch):
    req = urllib.request.Request(
        f"{FLOOR}/__control",
        data=json.dumps(patch).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    return json.loads(urllib.request.urlopen(req, timeout=5).read())


def main():
    control(
        {
            "entryDelayMs": 0,
            "entryAssetDelayMs": 0,
            "floorDelayMs": 0,
            "floorDelays": {"1": 0, "2": 0, "3": 0},
        }
    )
    errors = []
    matrix = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome", headless=True,
            args=["--no-first-run", "--no-default-browser-check"],
        )
        for width, height in [(390, 844), (768, 1024), (1280, 900)]:
            ctx = browser.new_context(viewport={"width": width, "height": height})
            page = ctx.new_page()
            page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            page.goto(f"{MAIN}/?embedTimeout=5000", wait_until="load")
            page.evaluate("document.getElementById('floor-guide').scrollIntoView({block:'start'})")
            page.wait_for_function(
                "() => window.__EMBED_DEMO__ && window.__EMBED_DEMO__.state.phase === 'ready'",
                timeout=15000,
            )
            time.sleep(0.4)
            frame = page.frame(url=lambda u: ":8102" in u)
            assert frame is not None, "floor frame not found"
            row = {"iframeCssWidth": page.evaluate(
                "() => Math.round(document.getElementById('floorFrame').getBoundingClientRect().width)")}
            for fid in ["1", "2", "3"]:
                frame.locator(f'.floor-tab[data-floor="{fid}"]').click()
                page.wait_for_function(
                    f"() => window.__EMBED_DEMO__.state.currentFloor === '{fid}'", timeout=8000)
                time.sleep(0.25)
                for density, btn in [("compact", '[data-density-set="compact"]'),
                                     ("comfortable", '[data-density-set="comfortable"]')]:
                    frame.locator(btn).click()
                    time.sleep(0.35)
                    info = frame.evaluate(
                        "() => ({"
                        "innerW: window.innerWidth,"
                        "scrollH: document.documentElement.scrollHeight,"
                        "bodyH: document.body.scrollHeight,"
                        "demoH: window.__FLOOR_DEMO__.state.lastHeight,"
                        "seq: window.__FLOOR_DEMO__.state.seq"
                        "})")
                    outer_h = page.evaluate("() => window.__EMBED_DEMO__.state.appliedHeight")
                    frame_h = page.evaluate(
                        "() => Math.round(document.getElementById('floorFrame').getBoundingClientRect().height)")
                    row[f"{fid}-{density}"] = {
                        **info, "outerApplied": outer_h, "iframeRectH": frame_h,
                        "match": outer_h == info["demoH"] == frame_h,
                    }
            matrix[width] = row
            ctx.close()
        browser.close()
    print(json.dumps(matrix, ensure_ascii=False, indent=2))
    print("\n== JS errors ==")
    print("\n".join(errors) if errors else "(none)")


if __name__ == "__main__":
    main()
