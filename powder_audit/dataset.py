"""数据集清单与配方表加载。

一个本地数据集目录的典型布局::

    data/scenarios/case_temp_most_independent/
    ├── dataset.json        # 通道定义、刻度倍率、单位
    ├── recipes.json        # 128 组（或少量）配方及各自的零点偏移
    ├── reports/             # 一份份班报（CSV / JSONL，可多个文件）
    │   ├── report_001_早班.csv
    │   └── report_002_夜班.csv
    └── truth/              # 生成参数真值 + 独立高精度参考值

配方里可以带 ``origins`` 覆盖某通道的仪表原点（临时配重 / 秤零点），
相关计算始终用原始整数刻度，原点只在换算工程单位时使用。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from .moments import ChannelScale

DEFAULT_CHANNEL_META: dict[str, dict[str, Any]] = {
    "humidity": {"label": "湿度", "unit": "%", "tick": "0.01", "origin_ticks": 0},
    "temperature": {"label": "温度", "unit": "°C", "tick": "0.001", "origin_ticks": 0},
    "reading_a": {"label": "配料秤读数", "unit": "kg", "tick": "0.001", "origin_ticks": 0, "role": "weight"},
    "reading_b": {"label": "落料秤读数", "unit": "kg", "tick": "0.001", "origin_ticks": 0},
    "deviation": {"label": "落料偏差(读数B-读数A)", "unit": "kg", "tick": "0.001", "origin_ticks": 0},
}


@dataclass
class Recipe:
    recipe_id: str
    name: str = ""
    target_reading_a_ticks: Optional[int] = None
    origins: dict[str, int] = field(default_factory=dict)
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class DatasetManifest:
    root: Optional[Path]
    name: str = ""
    channels: dict[str, ChannelScale] = field(default_factory=dict)
    labels: dict[str, str] = field(default_factory=dict)
    recipes: dict[str, Recipe] = field(default_factory=dict)
    raw: dict[str, Any] = field(default_factory=dict)

    def scale_for(self, channel: str, recipe_id: Optional[str] = None) -> ChannelScale:
        """取通道换算尺度；配方级 ``origins`` 覆盖默认原点。"""
        base = self.channels.get(channel) or ChannelScale(unit="", tick="1")
        origin = base.origin_ticks
        if recipe_id and recipe_id in self.recipes:
            origin = int(self.recipes[recipe_id].origins.get(channel, origin))
        return ChannelScale(unit=base.unit, tick=base.tick, origin_ticks=origin)


def _load_json(path: Path) -> Any:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def load_manifest(input_path: str | Path) -> DatasetManifest:
    """从输入路径推断数据集清单。

    输入是目录时读 ``dataset.json``；输入是文件时看其所在目录（或
    上一级）有没有 ``dataset.json``。找不到也返回带默认通道定义的
    清单——分析器对“裸 CSV”同样可用。
    """
    p = Path(input_path)
    search_dirs: list[Path] = []
    if p.is_dir():
        search_dirs.append(p)
    else:
        search_dirs.append(p.parent)
        if p.parent.name == "reports":
            search_dirs.append(p.parent.parent)

    manifest_path: Optional[Path] = None
    for d in search_dirs:
        candidate = d / "dataset.json"
        if candidate.is_file():
            manifest_path = candidate
            break

    manifest = DatasetManifest(root=manifest_path.parent if manifest_path else (p if p.is_dir() else p.parent))
    raw: dict[str, Any] = {}
    if manifest_path is not None:
        raw = _load_json(manifest_path)
        manifest.name = raw.get("name", manifest_path.parent.name)
        for ch, meta in DEFAULT_CHANNEL_META.items():
            merged = dict(meta)
            merged.update(raw.get("channels", {}).get(ch, {}))
            manifest.channels[ch] = ChannelScale(
                unit=str(merged.get("unit", "")),
                tick=str(merged.get("tick", "1")),
                origin_ticks=int(merged.get("origin_ticks", 0)),
            )
            manifest.labels[ch] = str(merged.get("label", ch))
    else:
        for ch, meta in DEFAULT_CHANNEL_META.items():
            manifest.channels[ch] = ChannelScale(
                unit=meta["unit"], tick=meta["tick"], origin_ticks=meta["origin_ticks"]
            )
            manifest.labels[ch] = meta["label"]

    # 配方表：manifest 显式指定，或约定文件名。
    recipes_file = raw.get("recipes_file", "recipes.json")
    recipes_path: Optional[Path] = None
    if manifest_path is not None:
        cand = manifest_path.parent / recipes_file
        if cand.is_file():
            recipes_path = cand
    if recipes_path is None and manifest.root is not None:
        cand = manifest.root / "recipes.json"
        if cand.is_file():
            recipes_path = cand
    if recipes_path is not None:
        data = _load_json(recipes_path)
        items = data.get("recipes", data) if isinstance(data, dict) else data
        for item in items:
            rid = str(item["recipe_id"])
            manifest.recipes[rid] = Recipe(
                recipe_id=rid,
                name=str(item.get("name", rid)),
                target_reading_a_ticks=(
                    None if item.get("target_reading_a_ticks") is None
                    else int(item["target_reading_a_ticks"])
                ),
                origins={k: int(v) for k, v in item.get("origins", {}).items()},
                extra={k: v for k, v in item.items() if k not in {
                    "recipe_id", "name", "target_reading_a_ticks", "origins"}},
            )
    return manifest
