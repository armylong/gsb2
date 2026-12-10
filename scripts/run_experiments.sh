#!/usr/bin/env bash
#
# run_experiments.sh - 可复现的长录制与正确性实验
#
# 产出(默认在仓库根的 longrun/ 下, 不在 build/ 内, make clean 不会误删;
# 该目录已在 .gitignore 中, 大文件不进仓库):
#   long.wvpk        大于 2 GiB 的确定性合成录制(48kHz / 4 通道, 含停录空隙)
#   gap_demo.wvpk    带停录空隙的小文件, 演示跨空隙时间窗
#   trunc_*.wvpk     long.wvpk 在不同位置的截断副本(逐个生成、逐个删除)
#   results.txt      全部命令、指标与结论
#
# 环境变量:
#   SMOKE=1   快速冒烟模式(小文件, 用于验证脚本本身), 默认跑完整长录制
#
# 用法: scripts/run_experiments.sh [工作目录]
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${1:-$ROOT/longrun}"
CLI="$ROOT/build/wvpk"
mkdir -p "$WORK"
RESULTS="$WORK/results.txt"
: > "$RESULTS"

if [ "${SMOKE:-0}" = "1" ]; then
    RATE=48000; CH=4; BLOCK=6000
    TARGET_BYTES=3000000
    HALF_SEC_FRAMES=24000
    GAP_AT=50000; GAP_LEN=12000
    WSTART=40000
else
    RATE=48000; CH=4; BLOCK=60000      # 每记录 60k 帧 = 480 KiB 负载
    TARGET_BYTES=2300000000            # > 2 GiB (2,147,483,648)
    HALF_SEC_FRAMES=24000
    GAP_AT=5000000; GAP_LEN=120000
    # 实际空隙从记录边界 5040000 开始; 窗起点选在空隙前 10000 帧,
    # 使这个半秒窗同时包含确认段与空隙
    WSTART=5030000
fi

log() { echo "$@" | tee -a "$RESULTS"; }
run() {
    log "\$ $*"
    "$@" 2>&1 | tee -a "$RESULTS"
    return "${PIPESTATUS[0]:-0}"
}
mib() { echo "scale=2; $1 / 1048576" | bc; }

log "=== WVPK experiment run, $(date -u +%Y-%m-%dT%H:%M:%SZ) (SMOKE=${SMOKE:-0}) ==="
log "host: $(uname -a)"
log "work dir: $WORK"
log

# ---------------------------------------------------------------- 1. 生成长录制
log "--- [1] generate recording (target $TARGET_BYTES bytes) ---"
LONG="$WORK/long.wvpk"
if [ "${REUSE:-0}" = "1" ] && [ -f "$LONG" ]; then
    log "REUSE=1: keep existing $LONG"
else
run "$CLI" gen "$LONG" --rate "$RATE" --channels "$CH" \
    --bytes "$TARGET_BYTES" --block-frames "$BLOCK" \
    --gap-frame "$GAP_AT" --gap-len "$GAP_LEN"
fi
ACTUAL=$(stat -f %z "$LONG")
log "actual file size: $ACTUAL bytes ($(mib "$ACTUAL") MiB, $(echo "scale=3; $ACTUAL/1073741824" | bc | sed 's/^\./0./') GiB)"
if [ "${SMOKE:-0}" != "1" ] && [ "$ACTUAL" -le 2147483648 ]; then
    log "FATAL: recording not larger than 2 GiB"; exit 1
fi
log

# ---------------------------------------------------------------- 2. 信息与全量 CRC
log "--- [2] info + full CRC verification (C reader) ---"
run "$CLI" info "$LONG"
run "$CLI" check "$LONG"
log

# ---------------------------------------------------------------- 3. Python 独立复核
log "--- [3] independent Python reference (full CRC, sampled values) ---"
run python3 -I "$ROOT/scripts/verify_wvpk.py" "$LONG" --sample-every 17
log

# ---------------------------------------------------------------- 4. 半秒窗内存
log "--- [4] read a continuous 0.5s window; measure peak RSS (limit 64 MiB) ---"
START=$WSTART
END=$((START + HALF_SEC_FRAMES))
log "\$ $CLI window $LONG --start-frame $START --end-frame $END --json > $WORK/window.json"
"$CLI" window "$LONG" --start-frame "$START" --end-frame "$END" \
    --json > "$WORK/window.json"
run /usr/bin/time -l "$CLI" window "$LONG" \
    --start-frame "$START" --end-frame "$END" > /dev/null
RSS=$(grep "maximum resident set size" "$RESULTS" | tail -1 | awk '{print $1}')
log "peak RSS for half-second window: $RSS bytes ($(mib "$RSS") MiB)"
if [ "$RSS" -ge 67108864 ]; then
    log "FATAL: peak RSS exceeds 64 MiB"; exit 1
fi
log "memory budget OK (< 64 MiB)"
run /usr/bin/time -l "$CLI" check "$LONG" > /dev/null
RSS2=$(grep "maximum resident set size" "$RESULTS" | tail -1 | awk '{print $1}')
log "peak RSS for full-file check: $RSS2 bytes ($(mib "$RSS2") MiB)"
log

# ---------------------------------------------------------------- 5. 双实现查询交叉比对
log "--- [5] cross-check C vs Python window query (absolute positions) ---"
run python3 -I "$ROOT/scripts/verify_wvpk.py" "$LONG" \
    --window "$START" "$END" --cli-json "$WORK/window.json"
log

# ---------------------------------------------------------------- 6. 任意位置截断
log "--- [6] truncation at arbitrary positions: only confirmed records, damage reported ---"
for CUT in 1000000 2000000 999999837; do
    [ "$CUT" -ge "$ACTUAL" ] && continue
    T="$WORK/trunc_$CUT.wvpk"
    head -c "$CUT" "$LONG" > "$T"
    log "  cut at $CUT -> size=$(stat -f %z "$T")"
    set +e
    "$CLI" info "$T" >> "$RESULTS" 2>&1
    RC=$?
    set -e
    log "  wvpk info exit code=$RC (3 means damage reported, expected)"
    python3 -I "$ROOT/scripts/verify_wvpk.py" "$T" --sample-every 5 \
        >> "$RESULTS" 2>&1 || true
    rm -f "$T"
done
# 末尾只缺几个字节的副本保留下来, 供下一步多文件演示
TAIL="$WORK/trunc_tail.wvpk"
head -c $((ACTUAL - 37)) "$LONG" > "$TAIL"
log "tail-truncated file: $(stat -f %z "$TAIL") bytes (source $ACTUAL, -37)"
log

# ---------------------------------------------------------------- 7. 多文件继续处理
log "--- [7] batch processing: one damaged file must not stop the next ---"
GOOD="$WORK/good.wvpk"
run "$CLI" gen "$GOOD" --rate 8000 --channels 2 --frames 50000 \
    --block-frames 5000
BATCH_RC=0
for f in "$GOOD" "$TAIL" "$GOOD"; do
    set +e
    "$CLI" check "$f" >> "$RESULTS" 2>&1
    RC=$?
    set -e
    log "check $(basename "$f") -> exit $RC"
    [ "$RC" -gt "$BATCH_RC" ] && BATCH_RC=$RC
done
log "batch finished, all three files processed (worst rc=$BATCH_RC, 3=damage tolerated)"
log

# ---------------------------------------------------------------- 8. 跨空隙时间窗
log "--- [8] time window spanning adjacent records and a recording gap ---"
GAP="$WORK/gap_demo.wvpk"
run "$CLI" gen "$GAP" --rate 1000 --channels 3 --frames 30000 \
    --block-frames 10000 --gap-frame 10000 --gap-len 4000
run "$CLI" window "$GAP" --start-sec 5 --end-sec 20
run "$CLI" read "$GAP" --start-frame 8000 --end-frame 18000 --verify
log

log "=== ALL EXPERIMENTS COMPLETE ==="
log "artifacts in $WORK:"
ls -lh "$WORK" | tee -a "$RESULTS"
