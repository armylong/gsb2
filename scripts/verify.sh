#!/usr/bin/env bash
# 一键自查（默认快速、无大磁盘写入）：gofmt、vet、全部单元测试（含稀疏 3GiB
# 档的 96MiB 内存预算子进程回归）、确定性对抗样例再生成。
#
# 需要在本机复跑真实 3.125GiB 长拍摄端到端时：
#   RUN_LONG=1 bash scripts/verify.sh
# 内置盘空间紧张时把长拍工作目录指到其他卷：
#   RUN_LONG=1 PSQ_WORK='/Volumes/<盘>/psq-longshot' bash scripts/verify.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "== gofmt =="
UNFORMATTED="$(gofmt -l cmd internal)"
if [ -n "$UNFORMATTED" ]; then
  echo "gofmt 需要格式化:"
  echo "$UNFORMATTED"
  exit 1
fi
echo "gofmt clean"

echo "== go vet =="
go vet ./...

echo "== go test (含稀疏 3GiB 内存预算回归) =="
go test ./... -count=1 -timeout 300s

echo "== 重新生成对抗样例 testdata/cases（确定性） =="
go run ./cmd/genfixtures --out testdata/cases

if [ "${RUN_LONG:-0}" = "1" ]; then
  echo "== 长拍摄端到端 + 96MiB 内存校验 =="
  bash scripts/longshot.sh
else
  echo "跳过 3GiB 真实长拍端到端（需要时 RUN_LONG=1；证据见 docs/VERIFICATION.md）"
fi

echo "VERIFY OK"
