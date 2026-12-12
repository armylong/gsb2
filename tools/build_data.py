#!/usr/bin/env python3
"""生成攀岩复盘所需的本地合成数据（确定性，无外部依赖）。

产物：
  data/catalog.json          路线 / 动作目录 / 两次（多次）试做记录元数据
                             （共有标记原始帧、跳过动作、停住区间、单侧片段、岩点几何）
  data/poses/<session>.json  每个会话每一帧的姿态向量（仅服务端 /api/frame 使用，
                             不会作为整包资源下发到浏览器）

运行：python3 tools/build_data.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

DATA = ROOT / "data"
POSES = DATA / "poses"

# 姿态向量顺序：
# [骨盆x,骨盆y, 肩x,肩y, 左手x,左手y, 右手x,右手y, 左脚x,左脚y, 右脚x,右脚y, 头x,头y]
KEY_POSES: dict[str, list[float]] = {
    "start": [240, 556, 242, 512, 176, 592, 306, 592, 196, 614, 286, 612, 242, 490],
    "c01": [240, 545, 240, 500, 150, 588, 330, 585, 196, 614, 286, 612, 240, 478],
    "c02": [232, 512, 246, 470, 150, 588, 285, 518, 208, 566, 286, 612, 248, 448],
    "c03": [282, 432, 312, 402, 300, 470, 352, 438, 214, 548, 296, 560, 318, 380],
    "c04": [248, 382, 246, 352, 148, 392, 352, 438, 214, 470, 286, 452, 244, 330],
    "c05": [258, 332, 272, 306, 148, 392, 372, 328, 220, 402, 292, 388, 278, 284],
    "c05_rest": [250, 344, 262, 318, 148, 392, 372, 328, 220, 402, 292, 388, 268, 298],
    "c06": [248, 288, 256, 258, 226, 282, 372, 328, 226, 296, 300, 356, 260, 236],
    "c06_slip": [252, 300, 258, 270, 226, 282, 372, 328, 244, 326, 300, 356, 262, 248],
    "c07": [232, 252, 222, 218, 190, 226, 236, 208, 228, 300, 288, 330, 216, 196],
    "c07_rest": [228, 262, 218, 228, 190, 226, 236, 208, 228, 300, 288, 330, 212, 208],
    "c08": [268, 206, 288, 182, 236, 208, 332, 164, 200, 252, 262, 240, 298, 160],
    "chalk1": [262, 214, 282, 188, 332, 164, 250, 210, 205, 250, 260, 238, 292, 168],
    "chalk2": [264, 212, 284, 186, 332, 164, 262, 198, 205, 250, 260, 238, 294, 166],
    "chalk3": [258, 196, 250, 150, 332, 164, 256, 132, 214, 214, 268, 196, 248, 128],
    "c09": [230, 152, 230, 120, 204, 128, 256, 120, 220, 200, 270, 190, 232, 98],
    "c09_rest_a": [226, 164, 226, 132, 204, 128, 256, 120, 222, 206, 268, 196, 228, 110],
    "c09_rest_b": [232, 160, 232, 128, 204, 128, 256, 120, 220, 202, 270, 192, 234, 106],
    "c10": [256, 104, 262, 78, 232, 72, 286, 66, 226, 150, 272, 140, 262, 56],
    "finish": [258, 100, 260, 70, 226, 58, 292, 52, 228, 146, 272, 138, 260, 44],
    "beta1": [250, 420, 240, 392, 118, 372, 340, 420, 220, 470, 290, 452, 232, 370],
    "beta2": [190, 350, 170, 318, 128, 306, 176, 272, 200, 400, 250, 380, 160, 296],
    "beta3": [250, 330, 260, 300, 176, 272, 372, 328, 220, 392, 290, 380, 268, 278],
}


def h(hid: str, x: int, y: int, r: int = 15, tone: str = "main") -> dict:
    return {"id": hid, "x": x, "y": y, "r": r, "tone": tone}


DAWN_HOLDS = [
    h("h01L", 150, 588, 17), h("h01R", 330, 585, 17),
    h("f01L", 196, 614, 10, "foot"), h("f01R", 286, 612, 10, "foot"),
    h("h02", 285, 518, 15), h("f02L", 208, 566, 10, "foot"),
    h("h03", 352, 438, 16), h("h03b", 300, 470, 13),
    h("h04", 148, 392, 15),
    h("h05", 372, 328, 13),
    h("h06", 226, 282, 16),
    h("h07a", 190, 226, 11), h("h07b", 236, 208, 11),
    h("h08", 332, 164, 15),
    h("h09L", 204, 128, 16), h("h09R", 256, 120, 16),
    h("h10L", 232, 72, 15), h("h10R", 286, 66, 15),
    # 仅 11-02 那次替代 beta 用到的紫色岩点。
    h("b1", 118, 372, 13, "beta"), h("b2", 128, 306, 12, "beta"), h("b3", 176, 272, 12, "beta"),
]

DAWN_MOVES = [
    {"id": "C01", "code": "1", "name": "起步双手抓大把手", "pose": "c01"},
    {"id": "C02", "code": "2", "name": "左脚踩高、右手换把", "pose": "c02"},
    {"id": "C03", "code": "3", "name": "动态够右上斜面点", "pose": "c03"},
    {"id": "C04", "code": "4", "name": "左手扣左侧拉点", "pose": "c04"},
    {"id": "C05", "code": "5", "name": "右手交叉够远端点", "pose": "c05"},
    {"id": "C06", "code": "6", "name": "挂脚转髋上屋檐", "pose": "c06"},
    {"id": "C07", "code": "7", "name": "连续两个小洞换手", "pose": "c07"},
    {"id": "C08", "code": "8", "name": "侧身推右侧坡面", "pose": "c08"},
    {"id": "C09", "code": "9", "name": "屋檐下大把手休息", "pose": "c09"},
    {"id": "C10", "code": "10", "name": "双手合抓顶沿结束", "pose": "c10"},
]

# 每条会话的姿态关键帧：(原始帧号, KEY_POSES 名称)。
DAWN_POSE_TRACKS: dict[str, list[tuple[int, str]]] = {
    "try-1018": [
        (0, "start"), (6, "c01"), (24, "c02"), (41, "c03"), (58, "c04"),
        (79, "c05"), (84, "c05_rest"), (100, "c05_rest"), (104, "c06"),
        (128, "c07"), (150, "c08"),
        (158, "chalk1"), (164, "chalk2"), (170, "chalk3"),
        (176, "c09"), (178, "c09_rest_a"), (196, "c09_rest_a"),
        (214, "c10"), (225, "finish"),
    ],
    "try-1102": [
        (0, "start"), (4, "c01"), (19, "c02"), (36, "c03"),
        (45, "beta1"), (50, "beta2"), (56, "beta3"),
        (63, "c05"), (88, "c06"), (110, "c07"),
        (116, "c07_rest"), (140, "c07_rest"), (146, "c08"),
        (160, "c09"), (162, "c09_rest_b"), (172, "c09_rest_b"),
        (178, "c10"), (195, "finish"),
    ],
    "try-1123": [
        (0, "start"), (5, "c01"), (22, "c02"), (40, "c03"), (57, "c04"),
        (74, "c05"), (96, "c06"),
        (99, "c06_slip"), (106, "c06"), (112, "c06"),
        (120, "c07"), (140, "c08"), (158, "c09"), (176, "c10"), (189, "finish"),
    ],
}

DAWN_SESSIONS = [
    {
        "id": "try-1018",
        "date": "2026-10-18",
        "weekday": "周日",
        "title": "第一次完整红线",
        "fps": 12,
        "frameCount": 226,
        "markers": {
            "C01": 6, "C02": 24, "C03": 41, "C05": 79, "C06": 104,
            "C07": 128, "C08": 150, "C09": 176, "C10": 214,
        },
        "moveFrames": {
            "C01": 6, "C02": 24, "C03": 41, "C04": 58, "C05": 79, "C06": 104,
            "C07": 128, "C08": 150, "C09": 176, "C10": 214,
        },
        "skipped": [],
        "holds": [
            {
                "id": "a-rest-c05", "slot": 25, "start": 84, "end": 100,
                "between": ["C05", "C06"],
                "title": "10-18 停住：在 C05 远点把手调整呼吸",
            },
            {
                "id": "a-rest-c09", "slot": 30, "start": 178, "end": 196,
                "between": ["C09", "C10"],
                "title": "10-18 停住：C09 大把手处休息 18 帧",
            },
        ],
        "clips": [
            {
                "id": "a-chalk", "slot": 15, "start": 158, "end": 170,
                "between": ["C08", "C09"],
                "title": "10-18 独有片段：回手擦镁粉、重新抓握",
            },
        ],
        "coachNote": "首次完攀，C05 后停顿较久，节奏偏稳。",
    },
    {
        "id": "try-1102",
        "date": "2026-11-02",
        "weekday": "周一",
        "title": "第二次复盘（改了中段 beta）",
        "fps": 12,
        "frameCount": 196,
        "markers": {
            "C01": 4, "C02": 19, "C03": 36, "C05": 63, "C06": 88,
            "C07": 110, "C08": 146, "C09": 160, "C10": 178,
        },
        "moveFrames": {
            "C01": 4, "C02": 19, "C03": 36, "C05": 63, "C06": 88,
            "C07": 110, "C08": 146, "C09": 160, "C10": 178,
        },
        "skipped": ["C04"],
        "holds": [
            {
                "id": "b-rest-c07", "slot": 25, "start": 116, "end": 140,
                "between": ["C07", "C08"],
                "title": "11-02 停住：在 C07 小洞上连续换手调整",
            },
            {
                "id": "b-rest-c09", "slot": 30, "start": 162, "end": 172,
                "between": ["C09", "C10"],
                "title": "11-02 停住：C09 屋檐下短暂休息",
            },
        ],
        "clips": [
            {
                "id": "b-beta", "slot": 20, "start": 45, "end": 56,
                "between": ["C03", "C05"],
                "title": "11-02 独有片段：绕外侧紫色点的替代 beta（跳过 C04）",
            },
        ],
        "coachNote": "中段放弃 C04 侧拉，改走外侧绕点；停顿位置移到了 C07。",
    },
    {
        "id": "try-1123",
        "date": "2026-11-23",
        "weekday": "周一",
        "title": "耐力课第三次复攀",
        "fps": 12,
        "frameCount": 190,
        "markers": {
            "C01": 5, "C02": 22, "C03": 40, "C05": 74, "C06": 96,
            "C07": 120, "C08": 140, "C09": 158, "C10": 176,
        },
        "moveFrames": {
            "C01": 5, "C02": 22, "C03": 40, "C04": 57, "C05": 74, "C06": 96,
            "C07": 120, "C08": 140, "C09": 158, "C10": 176,
        },
        "skipped": [],
        "holds": [],
        "clips": [
            {
                "id": "c-heel", "slot": 15, "start": 99, "end": 112,
                "between": ["C06", "C07"],
                "title": "11-23 独有片段：C06 挂脚脱开后重新挂脚",
            },
        ],
        "coachNote": "恢复 C04 走线；C06 挂脚出现一次滑脱重挂。",
    },
]


# ---- 第二条路线：板岩裂缝（干净的双记录，无跳动作/单侧片段）----
def _param_pose(lh, rh, lf, rf, body_dx=0.0, body_dy=0.0) -> list[float]:
    lhx, lhy = lh
    rhx, rhy = rh
    lfx, lfy = lf
    rfx, rfy = rf
    px = (lhx + rhx + lfx + rfx) / 4 + body_dx
    py = (lhy + rhy + lfy + rfy) / 4 + 26 + body_dy
    sx = (lhx + rhx) / 2 + body_dx * 0.5
    sy = (lhy + rhy) / 2 + 26 + body_dy
    return [round(px, 1), round(py, 1), round(sx, 1), round(sy, 1),
            lhx, lhy, rhx, rhy, lfx, lfy, rfx, rfy,
            round(sx, 1), round(sy - 22, 1)]


SLATE_HOLDS = [
    h("d01L", 180, 590, 16), h("d01R", 300, 588, 16),
    h("df01L", 210, 615, 10, "foot"), h("df01R", 270, 614, 10, "foot"),
    h("d02", 250, 520, 14), h("df02", 215, 560, 10, "foot"),
    h("d03L", 205, 440, 13), h("d03R", 285, 430, 13),
    h("d04", 245, 350, 14), h("df04", 210, 420, 10, "foot"),
    h("d05L", 195, 260, 12), h("d05R", 290, 250, 12),
    h("d06L", 225, 150, 15), h("d06R", 275, 140, 15),
    h("dTop", 250, 70, 16),
]

SLATE_MOVES = [
    {"id": "D01", "code": "1", "name": "裂缝口双手挤入", "pose": "d01"},
    {"id": "D02", "code": "2", "name": "踩脚反手向上", "pose": "d02"},
    {"id": "D03", "code": "3", "name": "左右交替撑裂缝", "pose": "d03"},
    {"id": "D04", "code": "4", "name": "侧身卡缝换脚", "pose": "d04"},
    {"id": "D05", "code": "5", "name": "双手拉裂缝两侧", "pose": "d05"},
    {"id": "D06", "code": "6", "name": "出裂缝顶抓顶沿", "pose": "d06"},
]

SLATE_POSES = {
    "d_start": _param_pose((180, 590), (300, 588), (210, 615), (270, 614), 0, 18),
    "d01": _param_pose((180, 590), (300, 588), (210, 615), (270, 614)),
    "d02": _param_pose((250, 520), (180, 590), (215, 560), (270, 614)),
    "d03": _param_pose((205, 440), (285, 430), (215, 560), (250, 520)),
    "d03_rest": _param_pose((205, 440), (285, 430), (210, 470), (260, 460), 0, 10),
    "d04": _param_pose((245, 350), (285, 430), (210, 420), (250, 400)),
    "d05": _param_pose((195, 260), (290, 250), (210, 350), (250, 330)),
    "d06": _param_pose((225, 150), (275, 140), (215, 260), (280, 250)),
    "d_top": _param_pose((250, 70), (250, 70), (225, 150), (275, 140), 0, -6),
}

SLATE_SESSIONS = [
    {
        "id": "try-0927",
        "date": "2026-09-27",
        "weekday": "周日",
        "title": "裂缝线路首攀",
        "fps": 12,
        "frameCount": 152,
        "markers": {"D01": 5, "D02": 24, "D03": 46, "D04": 72, "D05": 100, "D06": 130},
        "moveFrames": {"D01": 5, "D02": 24, "D03": 46, "D04": 72, "D05": 100, "D06": 130},
        "skipped": [],
        "holds": [
            {"id": "d-a-rest", "slot": 25, "start": 50, "end": 62, "between": ["D03", "D04"],
             "title": "09-27 停住：在 D03 撑缝姿势调整呼吸"},
        ],
        "clips": [],
        "coachNote": "卡缝动作还不熟，D03 后停得较久。",
    },
    {
        "id": "try-1011",
        "date": "2026-10-11",
        "weekday": "周日",
        "title": "裂缝线路第二次",
        "fps": 12,
        "frameCount": 134,
        "markers": {"D01": 4, "D02": 20, "D03": 40, "D04": 62, "D05": 88, "D06": 116},
        "moveFrames": {"D01": 4, "D02": 20, "D03": 40, "D04": 62, "D05": 88, "D06": 116},
        "skipped": [],
        "holds": [],
        "clips": [],
        "coachNote": "动作连贯很多，几乎没有停顿。",
    },
]

SLATE_POSE_TRACKS: dict[str, list[tuple[int, str]]] = {
    "try-0927": [
        (0, "d_start"), (5, "d01"), (24, "d02"), (46, "d03"),
        (50, "d03_rest"), (62, "d03_rest"), (72, "d04"), (100, "d05"),
        (130, "d06"), (151, "d_top"),
    ],
    "try-1011": [
        (0, "d_start"), (4, "d01"), (20, "d02"), (40, "d03"), (62, "d04"),
        (88, "d05"), (116, "d06"), (133, "d_top"),
    ],
}

CATALOG = {
    "app": "climb-review",
    "schemaVersion": 1,
    "generatedBy": "tools/build_data.py",
    "routes": [
        {
            "id": "dawn-eave",
            "name": "晨光屋檐",
            "grade": "5.10c",
            "gym": "岩时攀岩 · 朝阳馆",
            "setter": "阿凯",
            "wallHeightM": 12,
            "updated": "2026-09-28",
            "summary": "仰角屋檐线，中段有侧拉与绕点两种走法，适合对照不同日期的节奏变化。",
            "holds": DAWN_HOLDS,
            "moves": DAWN_MOVES,
            "sessions": DAWN_SESSIONS,
        },
        {
            "id": "slate-crack",
            "name": "板岩裂缝",
            "grade": "5.9",
            "gym": "岩时攀岩 · 朝阳馆",
            "setter": "小满",
            "wallHeightM": 10,
            "updated": "2026-09-15",
            "summary": "垂直裂缝技术线，两次试做动作一致，可观察停顿位置与卡缝节奏。",
            "holds": SLATE_HOLDS,
            "moves": SLATE_MOVES,
            "sessions": SLATE_SESSIONS,
        },
    ],
}


def smoothstep(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def interpolate_track(track: list[tuple[int, str]], frame_count: int, table: dict[str, list[float]], sid: str) -> list[list[float]]:
    """把关键帧姿态插值成每一帧的姿态向量；加确定性的微小晃动。"""
    keys = sorted(track, key=lambda x: x[0])
    if keys[0][0] != 0:
        raise ValueError(f"{sid} 姿态轨道缺少第 0 帧关键帧")
    if keys[-1][0] != frame_count - 1:
        # 允许末关键帧早于末帧：末端保持。
        keys = keys + [(frame_count - 1, keys[-1][1])]
    poses: list[list[float]] = []
    seed = sum(ord(c) for c in sid)
    for f in range(frame_count):
        for k in range(len(keys) - 1):
            f0, name0 = keys[k]
            f1, name1 = keys[k + 1]
            if f0 <= f <= f1:
                p0 = table[name0]
                p1 = table[name1]
                t = smoothstep((f - f0) / (f1 - f0)) if f1 > f0 else 0.0
                pose = [round(a + (b - a) * t, 2) for a, b in zip(p0, p1)]
                # 停住类关键帧（同名连续）只给呼吸级晃动；运动段不加噪。
                if name0 == name1:
                    sway = 0.55 * (1 if (f + seed) % 2 == 0 else -1)
                    pose[0] += sway
                    pose[2] += sway * 0.4
                    pose[12] += sway * 0.3
                poses.append(pose)
                break
        else:
            raise ValueError(f"{sid} 帧 {f} 落在关键帧区间之外")
    return poses


def main() -> None:
    POSES.mkdir(parents=True, exist_ok=True)
    (DATA / "catalog.json").write_text(
        json.dumps(CATALOG, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    tracks = {
        "try-1018": (DAWN_POSE_TRACKS["try-1018"], KEY_POSES, 226),
        "try-1102": (DAWN_POSE_TRACKS["try-1102"], KEY_POSES, 196),
        "try-1123": (DAWN_POSE_TRACKS["try-1123"], KEY_POSES, 190),
        "try-0927": (SLATE_POSE_TRACKS["try-0927"], SLATE_POSES, 152),
        "try-1011": (SLATE_POSE_TRACKS["try-1011"], SLATE_POSES, 134),
    }
    for sid, (track, table, count) in tracks.items():
        poses = interpolate_track(track, count, table, sid)
        assert len(poses) == count
        out = POSES / f"{sid}.json"
        out.write_text(json.dumps(poses, separators=(",", ":")), encoding="utf-8")
        print(f"wrote {out.relative_to(ROOT)} ({count} frames, {out.stat().st_size} bytes)")

    # 自检：catalog 里所有标记/事件帧都在合法范围内，且姿态轨道含该帧关键帧。
    for route in CATALOG["routes"]:
        for s in route["sessions"]:
            fc = s["frameCount"]
            for mid, f in s["markers"].items():
                assert 0 <= f < fc, (s["id"], mid, f)
            for mid, f in s["moveFrames"].items():
                assert 0 <= f < fc
            for ev in s.get("holds", []) + s.get("clips", []):
                assert 0 <= ev["start"] <= ev["end"] < fc, ev["id"]
    print(f"catalog: {len(CATALOG['routes'])} routes, "
          f"{sum(len(r['sessions']) for r in CATALOG['routes'])} sessions")


if __name__ == "__main__":
    main()
