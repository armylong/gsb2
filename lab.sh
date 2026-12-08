#!/usr/bin/env bash
# 霜桥气象站发布/缓存/断线实验室 —— 本地控制入口
# 用法:
#   ./lab.sh start              后台启动实验室服务器(日志 .lab/server.log)
#   ./lab.sh stop               停止后台服务器
#   ./lab.sh serve              前台启动(Ctrl-C 停止, 适合看实时日志)
#   ./lab.sh status             查看服务器与当前版本/网络状态
#   ./lab.sh reset              【一条命令】重置两通道版本=v1、网络=在线、清空请求轨迹
#   ./lab.sh publish <通道> <版本>   通道: station | legacy ; 版本: v1 | v2
#   ./lab.sh net on|off         模拟发布链路 在线 / 断线(服务器直接断连)
#   ./lab.sh trace [条数]       打印最近请求轨迹
#   ./lab.sh timeline [--headed] [--keep-server]
#                               用本机 Chrome 自动跑完整时间线并生成 reports/ 报告
set -euo pipefail
cd "$(dirname "$0")"

PORT="${LAB_PORT:-8787}"
BASE="http://127.0.0.1:${PORT}"
PID_FILE=".lab/server.pid"
LOG_FILE=".lab/server.log"

mkdir -p .lab

health() { curl -sf --max-time 2 "${BASE}/api/health" >/dev/null 2>&1; }

cmd="${1:-}"
shift || true

case "${cmd}" in
  start)
    if health; then
      echo "实验室服务器已在运行: ${BASE}"
    else
      rm -f "${PID_FILE}"
      nohup env LAB_PORT="${PORT}" node server/server.mjs >"${LOG_FILE}" 2>&1 &
      echo $! > "${PID_FILE}"
      for _ in $(seq 1 60); do health && break; sleep 0.1; done
      if health; then
        echo "已启动 (pid $(cat "${PID_FILE}"))，日志: ${LOG_FILE}"
        echo "  正规说明页 : ${BASE}/station/"
        echo "  故障复现页 : ${BASE}/legacy/"
        echo "  实验室控制台: ${BASE}/control/"
      else
        echo "启动失败，请看 ${LOG_FILE}" >&2
        tail -n 30 "${LOG_FILE}" >&2 || true
        exit 1
      fi
    fi
    ;;
  stop)
    if [[ -f "${PID_FILE}" ]] && kill -0 "$(cat "${PID_FILE}")" 2>/dev/null; then
      kill "$(cat "${PID_FILE}")" || true
      rm -f "${PID_FILE}"
      echo "已停止实验室服务器"
    else
      rm -f "${PID_FILE}"
      echo "服务器未在后台运行"
    fi
    ;;
  serve)
    exec env LAB_PORT="${PORT}" node server/server.mjs
    ;;
  status)
    if health; then
      echo "服务器: 运行中 ${BASE}"
      curl -s "${BASE}/api/state" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify(j.state,null,2));})'
    else
      echo "服务器未运行。先执行: ./lab.sh start"
      exit 1
    fi
    ;;
  reset)
    if ! health; then
      echo "服务器未运行，先启动: ./lab.sh start（默认状态本来就是 v1/在线/空轨迹）"
      exit 1
    fi
    node server/control-cli.mjs reset
    echo "→ 已重置：station=v1, legacy=v1, network=online, 轨迹已清空"
    echo "  浏览器侧缓存若也要清：说明页底部「注销 SW 并清缓存」，或直接跑 ./lab.sh timeline（每次用全新 Chrome 配置目录）"
    ;;
  publish)
    channel="${1:?用法: ./lab.sh publish station|legacy v1|v2}"
    version="${2:?用法: ./lab.sh publish station|legacy v1|v2}"
    node server/control-cli.mjs publish "${channel}" "${version}"
    ;;
  net)
    mode="${1:?用法: ./lab.sh net on|off}"
    node server/control-cli.mjs net "${mode}"
    ;;
  trace)
    node server/control-cli.mjs trace "${1:-40}"
    ;;
  timeline)
    node scripts/timeline.mjs "$@"
    ;;
  ""|-h|--help|help)
    sed -n '2,24p' ./lab.sh
    ;;
  *)
    echo "未知子命令: ${cmd}" >&2
    echo "可用: start stop serve status reset publish net trace timeline" >&2
    exit 2
    ;;
esac
