#!/usr/bin/env python3
import json, sys

path = sys.argv[1] if len(sys.argv) > 1 else "report/layout-stable-narrow.json"
d = json.load(open(path))
print("== outer events (key) ==")
for e in d["events"]:
    if e["ev"] in ("load-start", "approach-trigger", "iframe-load-event", "embed-ready",
                   "height-update", "stale-message-ignored"):
        print(e["t"], e["ev"], json.dumps(e["data"], ensure_ascii=False)[:240])

print("\ntraceMetrics:", json.dumps(d["traceMetrics"], ensure_ascii=False))
tr = d["trace"]
ready_t = [e["t"] for e in d["events"] if e["ev"] == "embed-ready"][0]
trig_t = [e["t"] for e in d["events"] if e["ev"] == "approach-trigger"][0]
print("trig_t", trig_t, "ready_t", ready_t)
print("\nTRACE around window:")
for p in tr:
    if trig_t - 300 <= p["t"] <= ready_t + 2000:
        print("TRACE", json.dumps(p, ensure_ascii=False))

print("\ncheckpoints:")
for c in d["checkpoints"]:
    print(c["label"], "afterY=", c["afterY"], "slotH=", c["slotH"], "frameH=", c["frameH"],
          "style=", c["frameStyleH"], "phase=", c["phase"], "applied=", c["appliedHeight"])

print("\nframe metrics:", json.dumps(d["frameMetrics"], ensure_ascii=False))
print("\nnetwork non-main:")
for r in d["network"]:
    if r["segment"] != "main-site":
        print(r["segment"], r["url"].split("?")[0].replace("http://127.0.0.1:8102", ":8102"),
              r["status"], "start", r["startRelMs"], "dur", r["durationMs"])
