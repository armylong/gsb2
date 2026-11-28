"""pytest 公共夹具: 无头 Qt、合成样片。"""

import os
import sys
from pathlib import Path

import pytest

# CI/无显示环境跑 Qt 测试
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from badpixel.sample import generate_sample  # noqa: E402


@pytest.fixture(scope="session")
def sample_path(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("sample") / "sample.mp4"
    generate_sample(path, with_audio=True)
    return path


@pytest.fixture(scope="session")
def no_audio_sample(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("sample_na") / "sample_na.mp4"
    generate_sample(path, with_audio=False)
    return path
