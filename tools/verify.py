#!/usr/bin/env python3
"""71338 任务的端到端核验脚本（真实 Chromium + CDP 网络记录）。

逐项核对 prompt 的 5 条要求：
  1. 目录页只含路线/动作目录；对照按共有标记定位，两侧原始帧号准确；
  2. 停住/跳过/单侧片段的归属一致，缺失侧明确反馈且不留旧图；
  3. 快速拖动 + 切换记录后迟到旧帧不得覆盖当前帧；意见持久化并能找回原帧；
  4. 冷开首屏脚本实际传输 <= 90KiB、无逐帧请求；进对照后只请求当前附近帧，
     全部真实请求落盘 tmp/verify/network-audit.json；
  5. 1280/390 两档宽度往返下 180 次拖动的回显 p95 <= 120ms，
     且每个定位点两侧读数/已显示帧一致。

运行：python3 tools/verify.py
退出码 0 表示全部关键检查通过。
"""

from __future__ import annotations

import json
import math
import statistics
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "tmp" / "verify"
OUT.mkdir(parents=True, exist_ok=True)
CATALOG_ROUTES = json.loads((ROOT / "data" / "catalog.json").read_text(encoding="utf-8"))["routes"]

A, B = "try-1018", "try-1102"
ROUTE = "dawn-eave"
LIMIT_SCRIPT_BYTES = 90 * 1024
P95_LIMIT_MS = 120

checks: list[dict] = []
console_errors: list[str] = []


def check(cid: str, name: str, ok: bool, detail: str = "", evidence: str = "") -> bool:
    checks.append({"id": cid, "name": name, "ok": bool(ok), "detail": detail, "evidence": evidence})
    print(f"[{'PASS' if ok else 'FAIL'}] {cid} {name}" + (f" — {detail}" if detail else ""))
    return bool(ok)


def p95(values: list[float]) -> float:
    if not values:
        return float("inf")
    xs = sorted(values)
    k = math.ceil(0.95 * len(xs)) - 1
    return xs[max(0, k)]


def start_server() -> tuple[subprocess.Popen, str]:
    log_f = open(OUT / "server.log", "wb")
    proc = subprocess.Popen(
        [sys.executable, str(ROOT / "server.py"), "--port", "0"],
        cwd=str(ROOT), stdout=subprocess.PIPE, stderr=log_f,
    )
    line = proc.stdout.readline().decode().strip()  # type: ignore[union-attr]
    if not line.startswith("LISTEN "):
        raise RuntimeError(f"服务器未输出 LISTEN: {line!r}")
    base = line.split()[1]
    for _ in range(50):
        try:
            with urllib.request.urlopen(base + "/api/health", timeout=1) as r:
                if r.status == 200:
                    break
        except Exception:
            time.sleep(0.1)
    else:
        raise RuntimeError("服务器健康检查失败")
    return proc, base


def fetch_align(base: str, a: str, b: str) -> dict:
    url = f"{base}/api/align?route={ROUTE}&a={a}&b={b}"
    with urllib.request.urlopen(url, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


class NetTracker:
    def __init__(self, page):
        self.cdp = page.context.new_cdp_session(page)
        self.req: dict[str, dict] = {}
        self.resp: dict[str, dict] = {}
        self.done: dict[str, int] = {}
        self.cdp.send("Network.enable")
        self.cdp.on("Network.requestWillBeSent", self._on_req)
        self.cdp.on("Network.responseReceived", self._on_resp)
        self.cdp.on("Network.loadingFinished", self._on_done)

    def _on_req(self, e):
        self.req[e["requestId"]] = {
            "url": e["request"]["url"], "type": e.get("type", ""),
            "method": e["request"]["method"],
        }

    def _on_resp(self, e):
        self.resp[e["requestId"]] = {
            "status": e["response"]["status"],
            "mime": e["response"].get("mimeType", ""),
        }

    def _on_done(self, e):
        self.done[e["requestId"]] = int(e.get("encodedDataLength", 0) or 0)

    def entries(self) -> list[dict]:
        out = []
        for rid, r in self.req.items():
            out.append({
                **r,
                "status": self.resp.get(rid, {}).get("status"),
                "mime": self.resp.get(rid, {}).get("mime", ""),
                "bytes": self.done.get(rid, 0),
            })
        return out


def attach_console(page):
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    page.on("console", lambda m: console_errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)


def wait_cr(page, js: str, timeout: int = 8000):
    page.wait_for_function(f"() => {{ try {{ return ({js}); }} catch (e) {{ return false; }} }}", timeout=timeout)


def set_slider(page, i: int):
    page.evaluate(
        "(i)=>{const el=document.querySelector('#scrubber');"
        "el.value=String(i);el.dispatchEvent(new Event('input',{bubbles:true}));}",
        i,
    )


def wait_pane_consistent(page, align: dict, i: int, a: str, b: str, timeout: int = 6000):
    page.wait_for_function(
        """([i,a,b]) => {
          const s = window.CR.getState();
          const st = window.CR.steps()[i];
          if (!st) return false;
          for (const [side,sid] of [['a',a],['b',b]]) {
            const f = st.frames ? st.frames[sid] : null;
            const p = s.panes[side];
            if (f == null) { if (!p.missing) return false; }
            else if (p.shownFrame !== f) return false;
          }
          return true;
        }""",
        arg=[i, a, b], timeout=timeout,
    )


def mulberry32(seed: int):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = state
        t = (t ^ (t >> 15)) & 0xFFFFFFFF
        t = (t * (1 | state)) & 0xFFFFFFFF
        t = (t ^ (t >> 7)) & 0xFFFFFFFF
        t = (t * (61 | t)) & 0xFFFFFFFF
        t = t ^ (t >> 14)
        return (t & 0xFFFFFFFF) / 4294967296

    return nxt


def main() -> int:
    proc, base = start_server()
    print(f"server: {base}")
    metrics: dict = {}
    report = {"base": base, "checks": checks, "metrics": metrics}
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=["--disable-extensions", "--force-color-profile=srgb"])

            # ============ 要求 4（冷开字节 + 无帧请求）& 要求 1（目录） ============
            ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
            page = ctx.new_page()
            attach_console(page)
            net = NetTracker(page)
            net.cdp.send("Network.setCacheDisabled", {"cacheDisabled": True})
            page.goto(base + "/", wait_until="load")
            page.wait_for_selector("#route-cards .route-card")
            page.wait_for_function("document.querySelectorAll('.move-jump').length >= 16")
            page.wait_for_timeout(900)
            page.screenshot(path=str(OUT / "01-catalog.png"))

            cat_entries = net.entries()
            script_entries = [e for e in cat_entries if e["type"] == "Script" or e["url"].split("?")[0].endswith(".js")]
            script_bytes = sum(e["bytes"] for e in script_entries)
            frame_on_catalog = [e for e in cat_entries if "/api/frame" in e["url"]]
            align_on_catalog = [e for e in cat_entries if "/api/align" in e["url"]]
            check("R4.1", "冷开目录首屏脚本实际传输 <= 90KiB",
                  script_bytes <= LIMIT_SCRIPT_BYTES,
                  f"脚本 {script_bytes} B = {script_bytes/1024:.1f} KiB；明细 "
                  + ", ".join(f"{Path(e['url']).name}:{e['bytes']}B({e['type']})" for e in script_entries),
                  "tmp/verify/network-audit.json")
            check("R4.2", "目录页不下载逐帧对照资源/不对齐数据",
                  not frame_on_catalog and not align_on_catalog,
                  f"frame 请求 {len(frame_on_catalog)} 条，align 请求 {len(align_on_catalog)} 条")
            check("R1.1", "目录页显示两条路线与完整动作目录",
                  "晨光屋檐" in page.content() and "板岩裂缝" in page.content()
                  and page.locator(".move-jump").count() == 16,
                  f"动作条目 {page.locator('.move-jump').count()} 个（10+6）")
            skip_chip = page.locator('#route-cards [data-route-id="dawn-eave"] .mf-skip').first
            check("R1.2", "目录中 C04 准确标注 11-02 跳过且给出两侧帧号",
                  skip_chip.count() == 1 and "跳过" in skip_chip.inner_text(),
                  skip_chip.inner_text() if skip_chip.count() else "未找到跳过标记")
            check("R1.3", "候选记录默认选两次不同日期（A=10-18 / B=11-02）",
                  page.input_value("#cat-a-dawn-eave") == A and page.input_value("#cat-b-dawn-eave") == B,
                  f"a={page.input_value('#cat-a-dawn-eave')}, b={page.input_value('#cat-b-dawn-eave')}")

            align_ab = fetch_align(base, A, B)
            N = len(align_ab["steps"])
            c03_entry = next(e for e in align_ab["entries"] if e.get("moveId") == "C03" and e["type"] == "marker")

            # ============ 要求 1：点目录动作进入对照，共有标记帧号准确 ============
            page.click('#route-cards [data-route="dawn-eave"][data-move="C03"]')
            wait_cr(page, "CR.getState().view==='compare' && CR.getState().stepCount===%d" % N)
            page.wait_for_function(
                "() => { const s=CR.getState(); return s.panes.a.shownFrame===41 && s.panes.b.shownFrame===36; }",
                timeout=8000)
            st = page.evaluate("() => CR.getState()")
            check("R1.4", "点 C03 定位到共有标记行，两侧原始帧为 A#41 / B#36",
                  st["step"] == c03_entry["step"] and st["panes"]["a"]["readout"] == "#41"
                  and st["panes"]["b"]["readout"] == "#36"
                  and st["panes"]["a"]["shownFrame"] == 41 and st["panes"]["b"]["shownFrame"] == 36,
                  f"step={st['step']}（期望 {c03_entry['step']}），读数 "
                  f"{st['panes']['a']['readout']} / {st['panes']['b']['readout']}，"
                  f"已显示 {st['panes']['a']['shownFrame']} / {st['panes']['b']['shownFrame']}")
            headers = page.evaluate(
                "() => [document.querySelector('.pane-a [data-session-title]').textContent,"
                "document.querySelector('.pane-a [data-session-meta]').textContent,"
                "document.querySelector('.pane-b [data-session-title]').textContent,"
                "document.querySelector('.pane-b [data-session-meta]').textContent]")
            check("R1.5", "两侧面板标题区分各自日期/记录/总帧数",
                  all(x and x != "—" for x in headers) and "2026-10-18" in headers[1] and "2026-11-02" in headers[3],
                  " | ".join(headers))
            page.screenshot(path=str(OUT / "02-compare-c03.png"))

            # ============ 要求 5（读数一致性部分）：全轨道 119 个定位点读数 ============
            read_mismatch = []
            for i in range(N):
                set_slider(page, i)
                s = page.evaluate("() => CR.getState()")
                step = align_ab["steps"][i]
                for side, sid in (("a", A), ("b", B)):
                    f = step["frames"].get(sid)
                    want = "—" if f is None else f"#{f}"
                    if s["panes"][side]["readout"] != want or s["step"] != i:
                        read_mismatch.append((i, side, want, s["panes"][side]["readout"]))
            check("R5.1", f"全部 {N} 个定位点拖动后两侧位置读数与对齐映射逐点一致",
                  not read_mismatch, f"不一致 {len(read_mismatch)} 处：{read_mismatch[:5]}")

            # ============ 每个定位点等待图片提交后，已显示帧也必须一致 ============
            img_mismatch = []
            for i in range(N):
                set_slider(page, i)
                try:
                    wait_pane_consistent(page, align_ab, i, A, B, timeout=4000)
                except Exception:
                    s = page.evaluate("() => CR.getState()")
                    img_mismatch.append((i, s["panes"]["a"], s["panes"]["b"]))
            check("R5.2", f"全部 {N} 个定位点两侧实际显示帧（含缺失态）与读数一致",
                  not img_mismatch, f"不一致 {len(img_mismatch)} 处：{img_mismatch[:3]}")

            # ============ 要求 2：跳过 / 单侧片段 / 停住 / 来回归属 ============
            page.click('.rail-entry[data-entry="move-C04"]')
            wait_cr(page, "CR.getState().step===28")
            page.wait_for_function("() => CR.getState().panes.b.missing===true", timeout=4000)
            c04_state = page.evaluate("() => CR.getState()")
            b_src = page.evaluate("() => document.querySelector('.pane-b [data-frame-img]').getAttribute('src')")
            b_reason = page.locator('.pane-b [data-missing-reason]').inner_text()
            check("R2.1", "C04 仅 A 完成：B 侧明确反馈跳过原因且旧图已清空",
                  c04_state["panes"]["a"]["shownFrame"] == 58
                  and c04_state["panes"]["b"]["missing"] and "跳过" in b_reason and "左手扣左侧拉点" in b_reason
                  and not b_src and c04_state["panes"]["b"]["shownFrame"] is None,
                  f"A shown={c04_state['panes']['a']['shownFrame']}；B reason={b_reason}；B img src={b_src!r}")
            page.screenshot(path=str(OUT / "03-c04-b-missing.png"))

            page.click('.rail-entry[data-entry="b-beta"]')
            wait_cr(page, "CR.getState().step===29")
            page.wait_for_function("() => CR.getState().panes.a.missing===true", timeout=4000)
            beta_state = page.evaluate("() => CR.getState()")
            a_src = page.evaluate("() => document.querySelector('.pane-a [data-frame-img]').getAttribute('src')")
            a_reason = page.locator('.pane-a [data-missing-reason]').inner_text()
            check("R2.2", "B 独有绕点片段：A 侧反馈「独有片段」且不留 C04 的图",
                  beta_state["panes"]["b"]["shownFrame"] == 45
                  and beta_state["panes"]["a"]["missing"] and "独有" in a_reason
                  and not a_src,
                  f"B shown={beta_state['panes']['b']['shownFrame']}；A reason={a_reason}；A img src={a_src!r}")

            page.click('.rail-entry[data-entry="a-rest-c05"]')
            wait_cr(page, "CR.getState().step===42")
            wait_pane_consistent(page, align_ab, 42, A, B)
            hold_state = page.evaluate("() => CR.getState()")
            exp42 = align_ab["steps"][42]["frames"]
            check("R2.3", "A 在 C05 停住区间：A=#84 停住帧，B 仍有映射帧（非缺失）",
                  hold_state["panes"]["a"]["shownFrame"] == exp42[A] == 84
                  and hold_state["panes"]["b"]["shownFrame"] == exp42[B]
                  and "停住" in page.locator('.pane-a [data-pane-state]').inner_text(),
                  f"A={hold_state['panes']['a']['shownFrame']} B={hold_state['panes']['b']['shownFrame']}（期望 B={exp42[B]}）")

            # 来回定位归属一致：条目 -> 别处 -> 同一条目，落点与读数完全相同
            page.click('.rail-entry[data-entry="move-C04"]')
            before = page.evaluate("() => CR.getState().panes")
            set_slider(page, 60)
            page.click('.rail-entry[data-entry="move-C04"]')
            wait_cr(page, "CR.getState().step===28")
            after = page.evaluate("() => CR.getState().panes")
            check("R2.4", "C04 条目来回定位归属一致（离开再回来仍是 A#58 / B 缺失）",
                  before["a"]["readout"] == after["a"]["readout"] == "#58"
                  and before["b"]["missing"] == after["b"]["missing"] is True
                  and after["b"]["readout"] == "—",
                  f"before A={before['a']['readout']}/B miss={before['b']['missing']}；"
                  f"after A={after['a']['readout']}/B miss={after['b']['missing']}")
            # 刻度点击也能回到 C10 标记
            tick_idx = next(i for i, e in enumerate(align_ab["entries"]) if e["id"] == "marker-C10")
            page.evaluate(f"document.querySelectorAll('#scrub-ticks .tick')[{tick_idx}].click()")
            wait_cr(page, f"CR.getState().step==={align_ab['entries'][tick_idx]['step']}")
            c10 = page.evaluate("() => CR.getState()")
            check("R2.5", "滑块刻度可定位到 C10 共有标记（A#214 / B#178）",
                  c10["panes"]["a"]["readout"] == "#214" and c10["panes"]["b"]["readout"] == "#178",
                  f"step={c10['step']}")
            ctx.close()

            # ============ 要求 3：弱网下快速拖动 + 切换记录，旧画面不得顶帧 ============
            ctxr = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
            rp = ctxr.new_page()
            attach_console(rp)
            rnet = NetTracker(rp)
            rnet.cdp.send("Network.emulateNetworkConditions", {
                "offline": False, "latency": 220,
                "downloadThroughput": 900_000, "uploadThroughput": 900_000,
            })
            rp.goto(f"{base}/#/route/{ROUTE}/compare?a={A}&b={B}&move=C05", wait_until="load")
            wait_cr(rp, f"CR.getState().stepCount==={N}", timeout=10000)
            c05_marker_step = next(e["step"] for e in align_ab["entries"]
                                   if e.get("moveId") == "C05" and e["type"] == "marker")
            wait_pane_consistent(rp, align_ab, c05_marker_step, A, B, timeout=12000)
            # 每一轮：先对滑块做 46 次快速跳动，立刻切换一侧记录，再核对最终状态。
            transitions = [
                ("#pair-b", "try-1123", (A, "try-1123")),
                ("#pair-a", "try-1102", ("try-1102", "try-1123")),
                ("#pair-b", A, ("try-1102", A)),
            ]
            race_rounds = []
            for rnd, (sel, val, (pa, pb)) in enumerate(transitions, start=1):
                rp.evaluate(
                    "(rnd) => { const el=document.querySelector('#scrubber'); const n=CR.steps().length;"
                    "for(let k=0;k<46;k++){ el.value=String((k*37+rnd*13)%n);"
                    "el.dispatchEvent(new Event('input',{bubbles:true})); } }", rnd)
                time.sleep(0.05)
                rp.select_option(sel, val)
                al_new = fetch_align(base, pa, pb)
                wait_cr(rp, f"CR.getState().pair.a==='{pa}' && CR.getState().pair.b==='{pb}'", timeout=8000)
                wait_cr(rp, f"CR.getState().stepCount==={len(al_new['steps'])}", timeout=8000)
                cur = rp.evaluate("() => CR.getState().step")
                try:
                    wait_pane_consistent(rp, al_new, cur, pa, pb, timeout=15000)
                    settled = True
                except Exception:
                    settled = False
                s = rp.evaluate("() => CR.getState()")
                ok = settled and s["panes"]["a"]["sid"] == pa and s["panes"]["b"]["sid"] == pb
                race_rounds.append({"round": rnd, "pair": [pa, pb], "settled": settled,
                                    "a": s["panes"]["a"], "b": s["panes"]["b"]})
                check(f"R3.1-r{rnd}", f"弱网快速拖动后切换到 {pa}/{pb}，迟到旧帧未覆盖当前帧",
                      ok, json.dumps({"step": s["step"], "a": s["panes"]["a"], "b": s["panes"]["b"]}, ensure_ascii=False)[:600])
            rp.screenshot(path=str(OUT / "04-after-switch.png"))
            ctxr.close()

            # ============ 要求 3：意见写入 -> 退出 -> 重开找回原帧 ============
            ctxn = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
            np_ = ctxn.new_page()
            attach_console(np_)
            np_.goto(f"{base}/#/route/{ROUTE}/compare?a={A}&b={B}", wait_until="load")
            wait_cr(np_, f"CR.getState().stepCount==={N}")
            np_.evaluate("() => CR.goStep(37)")  # C05 标记 A#79 B#63
            np_.wait_for_function("() => CR.getState().panes.a.shownFrame===79", timeout=6000)
            np_.click('.pane[data-pane="a"] [data-note-add]')
            note_text = "核验意见：C05 交叉手时右手点再高一点，左脚提前踩稳"
            np_.fill('.pane[data-pane="a"] [data-note-text]', note_text)
            np_.click('.pane[data-pane="a"] [data-note-save]')
            np_.wait_for_function("() => CR.getState().notes.length===1")
            note = np_.evaluate("() => CR.getState().notes[0]")
            check("R3.2", "意见按 路线+记录+原始帧 持久化（A/try-1018/#79）",
                  note["routeId"] == ROUTE and note["sid"] == A and note["frame"] == 79
                  and note["text"] == note_text and note["pair"] == {"a": A, "b": B},
                  json.dumps(note, ensure_ascii=False))
            chip_text = np_.locator('.pane-a .note-chip .nc-text').inner_text()
            check("R3.3", "当前帧面板立即显示该意见 chip", note_text in chip_text, chip_text[:80])
            # 退出回目录
            np_.goto(base + "/#/", wait_until="load")
            np_.wait_for_selector("#notes-list .note-card")
            card_text = np_.locator("#notes-list .note-card").inner_text()
            check("R3.4", "重开目录后意见列表可见并标注原记录日期与帧号",
                  note_text in card_text and "原始帧 #79" in card_text and "2026-10-18" in card_text,
                  card_text.replace("\n", " | ")[:160])
            np_.click(f'#notes-list [data-jump-note="{note["id"]}"]')
            np_.wait_for_function("() => CR.getState().view==='compare'")
            np_.wait_for_function(
                "() => { const s=CR.getState(); return s.step===37 && s.panes.a.readout==='#79' "
                "&& s.panes.a.shownFrame===79 && document.querySelector('.pane-a .note-chip .nc-text'); }",
                timeout=8000)
            restored = np_.evaluate("() => CR.getState()")
            check("R3.5", "从意见跳回准确恢复原来那次记录的原始帧 #79",
                  restored["pair"]["a"] == A and restored["step"] == 37
                  and restored["panes"]["a"]["readout"] == "#79"
                  and restored["panes"]["a"]["shownFrame"] == 79,
                  f"pair={restored['pair']} step={restored['step']} A={restored['panes']['a']['readout']}")
            np_.screenshot(path=str(OUT / "05-note-restored.png"))
            # 整页刷新（等于关掉页面再开同一深链）
            np_.reload(wait_until="networkidle")
            np_.wait_for_function(
                "() => { const s=CR.getState(); return s.view==='compare' && s.step===37 "
                "&& s.panes.a.shownFrame===79 && document.querySelector('.pane-a .note-chip'); }",
                timeout=10000)
            check("R3.6", "刷新/重开深链后仍回到原会话原帧且意见还在", True,
                  "reload 后 step=37, A shown=#79, chip 存在")
            ctxn.close()

            # ============ 要求 4：进入对照后的真实请求审计 ============
            ctxn2 = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
            npage = ctxn2.new_page()
            attach_console(npage)
            nnet = NetTracker(npage)
            npage.goto(base + "/", wait_until="load")
            npage.wait_for_selector("#route-cards .route-card")
            npage.wait_for_timeout(500)
            npage.click(f'#route-cards [data-enter="{ROUTE}"]')
            wait_cr(npage, f"CR.getState().stepCount==={N}")
            # 不拖动，等待首屏定位 + 附近预取完成
            npage.wait_for_timeout(1800)
            early = [e for e in nnet.entries() if "/api/frame" in e["url"]]
            from urllib.parse import urlparse, parse_qs
            def frame_key(u):
                q = parse_qs(urlparse(u).query)
                return q.get("session", [""])[0], int(q.get("f", [-1])[0])
            early_keys = sorted({frame_key(e["url"]) for e in early})
            entry_step = align_ab["entries"][0]["step"]  # C01 标记
            nearby_frames = set()
            for d in (-2, -1, 0, 1, 2):
                st = align_ab["steps"][entry_step + d]
                if st:
                    for sid in (A, B):
                        if sid in st.get("frames", {}):
                            nearby_frames.add((sid, st["frames"][sid]))
            out_of_window = [k for k in early_keys if k not in nearby_frames]
            check("R4.3", "进入对照初始只请求当前标记前后附近帧（≤2 行窗口）",
                  not out_of_window and len(early_keys) <= 12,
                  f"初始帧请求 {len(early_keys)} 个不同 (会话,帧)：{early_keys}；窗口外 {out_of_window}",
                  "tmp/verify/network-audit.json")
            # 打开页内真实请求记录表
            npage.click("#net-drawer summary")
            npage.wait_for_selector("#net-log tr", timeout=5000)
            net_rows = npage.locator("#net-log tr").count()
            check("R4.4", "页内帧请求记录表有真实请求记录可核对", net_rows >= len(early_keys),
                  f"表格行数 {net_rows}，初始请求 {len(early)} 条")
            npage.screenshot(path=str(OUT / "06-net-log.png"))
            # 完整扫一遍轨道，制造跨全路线的真实帧请求，落盘审计
            for i in range(N):
                set_slider(npage, i)
            npage.wait_for_timeout(2500)
            all_entries = nnet.entries()
            audit = {
                "base": base,
                "catalog_load": [e for e in all_entries if e["url"].endswith("/") or "/api/catalog" in e["url"] or e["type"] in ("Script", "Stylesheet")],
                "compare_api": [e for e in all_entries if "/api/align" in e["url"]],
                "frame_requests": [e for e in all_entries if "/api/frame" in e["url"]],
            }
            (OUT / "network-audit.json").write_text(json.dumps(audit, ensure_ascii=False, indent=1), encoding="utf-8")
            frame_reqs = audit["frame_requests"]
            valid = all(0 <= frame_key(e["url"])[1] < next(s["frameCount"] for r in CATALOG_ROUTES if r["id"] == ROUTE for s in r["sessions"] if s["id"] == frame_key(e["url"])[0])
                        for e in frame_reqs)
            distinct_sessions = {frame_key(e["url"])[0] for e in frame_reqs}
            check("R4.5", "逐帧资源均为单帧按需端点且帧号合法，无整包帧资源",
                  valid and all("/api/frame?" in e["url"] for e in frame_reqs) and len(frame_reqs) > 50,
                  f"帧请求 {len(frame_reqs)} 条，覆盖会话 {sorted(distinct_sessions)}；审计已写 tmp/verify/network-audit.json")
            ctxn2.close()

            # ============ 要求 5：180 次拖动 / 两档宽度往返 / p95 回显 ============
            ctxp = browser.new_context(viewport={"width": 1280, "height": 800}, locale="zh-CN")
            pp = ctxp.new_page()
            attach_console(pp)
            pnet = NetTracker(pp)
            # 帧数据陆续到达：模拟有一点差的网络（延迟 + 限速），回显不应等帧
            pnet.cdp.send("Network.emulateNetworkConditions", {
                "offline": False, "latency": 120,
                "downloadThroughput": 700_000, "uploadThroughput": 700_000,
            })
            pp.goto(f"{base}/#/route/{ROUTE}/compare?a={A}&b={B}", wait_until="load")
            wait_cr(pp, f"CR.getState().stepCount==={N}", timeout=10000)
            rnd = mulberry32(71338)
            targets = [int(rnd() * N) for _ in range(180)]
            samples = []
            batch_size = 18
            for batch in range(10):
                width = 1280 if batch % 2 == 0 else 390
                height = 800 if width == 1280 else 844
                pp.set_viewport_size({"width": width, "height": height})
                batch_targets = targets[batch * batch_size:(batch + 1) * batch_size]
                batch_samples = pp.evaluate(
                    """(targets) => {
                      const el = document.querySelector('#scrubber');
                      const out = [];
                      for (const target of targets) {
                        const t0 = performance.now();
                        el.value = String(target);
                        el.dispatchEvent(new Event('input', {bubbles:true}));
                        const t1 = performance.now();
                        const s = window.CR.getState();
                        const st = window.CR.steps()[target];
                        const ra = document.querySelector('.pane-a [data-frame-readout]').textContent;
                        const rb = document.querySelector('.pane-b [data-frame-readout]').textContent;
                        const ea = st.frames[s.pair.a] == null ? '—' : '#' + st.frames[s.pair.a];
                        const eb = st.frames[s.pair.b] == null ? '—' : '#' + st.frames[s.pair.b];
                        out.push({target, syncMs: +(t1 - t0).toFixed(3), ok: ra === ea && rb === eb});
                      }
                      return out;
                    }""", batch_targets)
                samples.extend(batch_samples)
                pp.wait_for_timeout(60)
            pp.screenshot(path=str(OUT / "07-perf-mobile-390.png"))
            sync_ms = [s["syncMs"] for s in samples]
            echo_p95 = p95(sync_ms)
            all_ok = all(s["ok"] for s in samples)
            metrics["perf180"] = {
                "n": len(samples), "p95_sync_ms": round(echo_p95, 3),
                "p50_ms": round(statistics.median(sync_ms), 3),
                "max_ms": round(max(sync_ms), 3), "readout_all_consistent": all_ok,
                "width_pattern": "1280x800 <-> 390x844, 每18次切换",
                "network_throttle": "latency 120ms, 700KB/s",
                "samples": samples,
            }
            (OUT / "perf-180.json").write_text(json.dumps(metrics["perf180"], ensure_ascii=False, indent=1), encoding="utf-8")
            check("R5.3", "180 次拖动（1280↔390 往返、弱网帧陆续到达）回显 p95 ≤ 120ms",
                  echo_p95 <= P95_LIMIT_MS,
                  f"p95={echo_p95:.2f}ms p50={statistics.median(sync_ms):.2f}ms max={max(sync_ms):.2f}ms",
                  "tmp/verify/perf-180.json")
            check("R5.4", "180 次拖动每次两侧位置读数均与映射一致", all_ok,
                  f"不一致 {sum(1 for s in samples if not s['ok'])} 次")
            ctxp.close()

            # ============ 控制台错误 ============
            real_errors = [e for e in console_errors if "favicon" not in e.lower()]
            check("R6.1", "浏览器控制台无未捕获错误", not real_errors,
                  f"{len(real_errors)} 条：" + " || ".join(real_errors[:5]))

            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()

    passed = sum(1 for c in checks if c["ok"])
    failed = len(checks) - passed
    report_md = ["# 71338 端到端核验报告", "", f"- 服务地址: {base}", f"- 通过 {passed}/{len(checks)}", ""]
    for c in checks:
        report_md.append(f"## {'✅' if c['ok'] else '❌'} {c['id']} {c['name']}")
        if c["detail"]:
            report_md.append(f"- 证据: {c['detail']}")
        if c["evidence"]:
            report_md.append(f"- 产物: `{c['evidence']}`")
        report_md.append("")
    (OUT / "verify-report.md").write_text("\n".join(report_md), encoding="utf-8")
    (OUT / "verify-result.json").write_text(
        json.dumps({"passed": passed, "failed": failed, "checks": checks, "metrics": metrics},
                   ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n==== {passed}/{len(checks)} checks passed, report: tmp/verify/verify-report.md ====")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
