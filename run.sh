#!/usr/bin/env bash
# 启动齿音抑制试音台; 首次运行会建虚拟环境并安装依赖.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x .venv/bin/python ]; then
  echo "创建虚拟环境 .venv ..."
  python3 -m venv .venv
  .venv/bin/pip install --upgrade pip >/dev/null
  .venv/bin/pip install -r requirements.txt
fi

exec .venv/bin/python -m deesser "$@"
