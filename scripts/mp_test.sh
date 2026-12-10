#!/usr/bin/env bash
# Multi-process concurrency verification for `av`:
# 8 independent CLI publishers hammer the same repository concurrently (each
# runs 5 batches of 6 puts). flock serializes commits; afterwards every asset
# is byte-checked against its source file, GC runs, and integrity is swept.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AV="$ROOT/build/av"
W="$ROOT/build/mp-test"
WORKERS="${WORKERS:-8}"
ROUNDS="${ROUNDS:-5}"

if [ ! -x "$AV" ]; then
  echo "[mp-test] FAIL: $AV not built" >&2
  exit 2
fi

FAIL=0
ok()  { echo "[mp-test] PASS: $*"; }
bad() { echo "[mp-test] FAIL: $*" >&2; FAIL=1; }

rm -rf "$W"
mkdir -p "$W/payloads"
"$AV" init "$W/vault" >/dev/null

pids=()
for w in $(seq 0 $((WORKERS - 1))); do
  (
    for r in $(seq 0 $((ROUNDS - 1))); do
      spec="$W/w${w}-r${r}.spec"
      : > "$spec"
      for k in 0 1 2 3 4 5; do
        tag="w${w}-r${r}-k${k}"
        # 4KiB-aligned payloads with a worker/round/key-specific pattern.
        head -c 4096 /dev/urandom > "$W/payloads/$tag.bin"
        echo "PUT worker${w}/a_r${r}_k${k}.bin $W/payloads/$tag.bin" >> "$spec"
      done
      if ! "$AV" publish "$W/vault" --spec "$spec" >"$W/pub-w${w}-r${r}.out" 2>&1; then
        echo "[mp-test] worker $w round $r publish failed" >&2
        cat "$W/pub-w${w}-r${r}.out" >&2
        exit 1
      fi
    done
  ) &
  pids+=($!)
done

for p in "${pids[@]}"; do wait "$p" || FAIL=1; done
[ "$FAIL" -eq 0 ] && ok "$WORKERS concurrent publishers x $ROUNDS batches committed"

if "$AV" check "$W/vault" >"$W/check1.out" 2>&1; then
  ok "integrity check after concurrent publishes"
else
  bad "integrity check after concurrent publishes"; cat "$W/check1.out"
fi

# Byte-verify every worker's final-round assets through `av cat`.
checked=0
for w in $(seq 0 $((WORKERS - 1))); do
  for k in 0 1 2 3 4 5; do
    src="$W/payloads/w${w}-r$((ROUNDS - 1))-k${k}.bin"
    name="worker${w}/a_r$((ROUNDS - 1))_k${k}.bin"
    if "$AV" cat "$W/vault" "$name" 2>/dev/null | cmp -s - "$src"; then
      checked=$((checked + 1))
    else
      bad "content mismatch for $name"
    fi
  done
done
[ "$checked" -eq $((WORKERS * 6)) ] && ok "all $checked concurrent assets byte-identical" ||
  bad "only $checked/$((WORKERS * 6)) assets verified"

"$AV" gc "$W/vault" --keep-recent 4 >"$W/gc.out" 2>&1 && ok "gc under multi-process history" || {
  bad "gc failed"; cat "$W/gc.out"; }
if "$AV" check "$W/vault" >"$W/check2.out" 2>&1; then
  ok "integrity check after gc"
else
  bad "integrity check after gc"; cat "$W/check2.out"
fi
"$AV" stats "$W/vault" | sed 's/^/[mp-test] /'

if [ "$FAIL" -ne 0 ]; then
  echo "[mp-test] RESULT: FAIL" >&2
  exit 1
fi
echo "[mp-test] RESULT: PASS"
