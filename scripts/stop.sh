#!/usr/bin/env bash
# 停止由 scripts/start.sh 启动的双站点服务器（按 pid 文件，兜底按端口）
set -uo pipefail
cd "$(dirname "$0")/.."

if [ -f report/server.pid ]; then
  pid="$(cat report/server.pid 2>/dev/null || true)"
  if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    sleep 0.5
    kill -9 "$pid" 2>/dev/null || true
    echo "stopped server pid=$pid"
  fi
  rm -f report/server.pid
fi

for port in 8101 8102; do
  pids="$(lsof -tnP -iTCP:${port} -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "$pids" | xargs kill 2>/dev/null || true
    echo "freed port $port (pid: $pids)"
  fi
done
