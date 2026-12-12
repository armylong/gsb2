"""把仓库根目录加入 sys.path，保证从任意 cwd 运行测试都能导入 sev_rank。"""
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
