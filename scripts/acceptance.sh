#!/usr/bin/env bash
# 称量批次记录工具 · 完整验收脚本
# 依次执行: 格式检查 -> vet -> 全量测试 -> 竞态测试 -> 构建 ->
#           端到端演示(含并发导出/幂等/返工) -> HTTP 看板冒烟 ->
#           一百万读数规模基准(重新生成 records/ 用时与正确性记录)。
# 任一环节失败立即非零退出。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
mkdir -p records tmp
exec > >(tee records/acceptance-run.log) 2>&1

say() { printf '\n==================== %s ====================\n' "$*"; }

say "0/7 环境"
go version
echo "模块: $(head -1 go.mod)"

say "1/7 格式与静态检查"
gofmt -w cmd internal
UNFORMATTED="$(gofmt -l cmd internal || true)"
if [ -n "$UNFORMATTED" ]; then
  echo "仍有未格式化文件: $UNFORMATTED"
  exit 1
fi
go vet ./...
echo "gofmt + go vet 通过"

say "2/7 全量测试(含 WAL/存储/导出/HTTP/CLI 子进程崩溃/SIGKILL)"
go test ./... -count=1

say "3/7 竞态检测(并发写入 vs 并发导出/导入封存交错)"
go test -race ./... -count=1

say "4/7 构建 CLI"
go build -o bin/wb ./cmd/wb
./bin/wb version

say "5/7 端到端场景演示(五条需求的业务断言)"
rm -rf tmp/accept-demo
./bin/wb demo --data tmp/accept-demo > records/demo-transcript.txt
grep -q "全部场景断言通过" records/demo-transcript.txt
echo "演示通过, 完整逐行记录: records/demo-transcript.txt"
grep -E "✅|🎉" records/demo-transcript.txt | tail -8

say "6/7 HTTP 本地看板冒烟"
SMOKE_DATA="tmp/serve-smoke"
SMOKE_LOG="tmp/serve-smoke.log"
rm -rf "$SMOKE_DATA" "$SMOKE_LOG" tmp/serve-smoke.json
./bin/wb serve --addr 127.0.0.1:18080 --data "$SMOKE_DATA" >"$SMOKE_LOG" 2>&1 &
SRV_PID=$!
cleanup_srv() { kill "$SRV_PID" 2>/dev/null || true; wait "$SRV_PID" 2>/dev/null || true; }
trap cleanup_srv EXIT
READY=0
for _ in $(seq 1 60); do
  if curl -sf http://127.0.0.1:18080/api/overview >/dev/null 2>&1; then READY=1; break; fi
  sleep 0.1
done
if [ "$READY" != "1" ]; then
  echo "HTTP 服务未就绪, 日志:"; cat "$SMOKE_LOG"; exit 1
fi
curl -sf http://127.0.0.1:18080/ | grep -q "称量批次"
curl -sf -X POST http://127.0.0.1:18080/api/batches \
  -H 'Content-Type: application/json' -d '{"id":"SMOKE","name":"冒烟批次","unit":"g"}' | grep -q '"ok":true'
curl -sf -X POST http://127.0.0.1:18080/api/batches/SMOKE/readings \
  -H 'Content-Type: application/json' -d '{"sample_id":"X1","value":1.25,"operator":"smoke"}' | grep -q '"ok":true'
curl -sf -X POST http://127.0.0.1:18080/api/batches/SMOKE/seal \
  -H 'Content-Type: application/json' -d '{"key":"smoke-k1"}' | grep -q '"version":1'
curl -sf "http://127.0.0.1:18080/api/batches/SMOKE/export?version=1&format=json" -o tmp/serve-smoke.json
./bin/wb export-verify --file tmp/serve-smoke.json | grep -q "✅"
cleanup_srv
trap - EXIT
echo "HTTP 页面/API/封存/导出校验冒烟通过"

say "7/7 一百万读数规模基准(无关批次 K=10..10000, 固定预览 200 行)"
./bin/wb bench-preview \
  --total 1000000 --target-rows 500 --limit 200 \
  --unrelated 10,100,1000,10000 --iters 51 \
  --data tmp/bench-preview \
  --out records/preview-performance.json \
  --md records/preview-performance.md

say "验收完成"
echo "证据文件:"
echo "  records/demo-transcript.txt        端到端业务/并发断言逐行记录"
echo "  records/preview-performance.md     百万读数用时 + 正确性记录(人读)"
echo "  records/preview-performance.json  同上机器可读原始数据"
echo "  records/acceptance-run.log         本次验收完整日志"
echo "ALL_ACCEPTANCE_OK"
