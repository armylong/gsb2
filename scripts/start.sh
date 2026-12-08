#!/usr/bin/env bash
# 启动两个本地站点（8101 主站 / 8102 楼层站），日志写入 report/server.log
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p report

if lsof -nP -iTCP:8101 -sTCP:LISTEN >/dev/null 2>&1 || lsof -nP -iTCP:8102 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 8101/8102 已有监听进程，跳过启动（如为旧实例请先 bash scripts/stop.sh）"
else
  nohup node server/serve.mjs > report/server.log 2>&1 &
  echo $! > report/server.pid
  echo "server pid=$(cat report/server.pid)"
fi

for i in $(seq 1 50); do
  if curl -sf --max-time 1 http://127.0.0.1:8101/__health >/dev/null 2>&1 \
     && curl -sf --max-time 1 http://127.0.0.1:8102/__health >/dev/null 2>&1; then
    echo "==> 主站   http://127.0.0.1:8101/"
    echo "==> 楼层站 http://127.0.0.1:8102/floor.html"
    echo "日志：report/server.log"
    exit 0
  fi
  sleep 0.2
done
echo "服务器启动超时，见 report/server.log" >&2
tail -40 report/server.log >&2 || true
exit 1
