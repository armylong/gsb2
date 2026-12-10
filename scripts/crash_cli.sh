#!/usr/bin/env bash
# External-process crash / kill verification for the `av` CLI.
#
#  - deterministic fault injection at every commit stage (SIGKILL via the
#    AV_CRASH_STAGE hook) and recovery via `av check`;
#  - 20 rounds of timing-random `kill -9` against real publishes;
#  - a functional smoke for rename / delete / prefix pagination / bytes.
#
# Requires: build/av (built by scripts/run_all_checks.sh).
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AV="$ROOT/build/av"
W="$ROOT/build/cli-crash"

if [ ! -x "$AV" ]; then
  echo "[cli-crash] FAIL: $AV not built; run: cmake -S . -B build && cmake --build build" >&2
  exit 2
fi

FAIL=0
ok()   { echo "[cli-crash] PASS: $*"; }
bad()  { echo "[cli-crash] FAIL: $*" >&2; FAIL=1; }

rm -rf "$W"
mkdir -p "$W/payloads"

"$AV" init "$W/vault" >/dev/null

# Seed 12 assets (one release).
: > "$W/seed.spec"
for i in $(seq 0 11); do
  n=$(printf "%02d" "$i")
  head -c 4096 /dev/urandom > "$W/payloads/seed$n.bin"
  echo "PUT seed/asset_$n.bin $W/payloads/seed$n.bin" >> "$W/seed.spec"
done
"$AV" publish "$W/vault" --spec "$W/seed.spec" >/dev/null
if "$AV" check "$W/vault" >/dev/null 2>&1; then ok "seed release check"; else bad "seed check"; fi

# ---- Deterministic crash points (the library kills itself with SIGKILL) ----
for stage in after_blob after_manifest torn_wal after_wal; do
  spec="$W/stage-$stage.spec"
  : > "$spec"
  for k in 0 1 2; do
    tag="$stage-$k"
    head -c 8192 /dev/urandom > "$W/payloads/s-$tag.bin"
    echo "PUT stage/$stage-$k.bin $W/payloads/s-$tag.bin" >> "$spec"
    # Self-contained batch: the rename source is created by the preceding PUT.
    echo "RENAME stage/$stage-$k.bin stage/$stage-$k.mv" >> "$spec"
  done

  rc=0
  AV_CRASH_STAGE="$stage" "$AV" publish "$W/vault" --spec "$spec" \
      >"$W/stage-$stage.out" 2>&1 || rc=$?
  if [ "$rc" -eq 137 ] || [ "$rc" -gt 128 ]; then
    ok "crash stage $stage terminated by signal (rc=$rc)"
  else
    bad "crash stage $stage expected SIGKILL, got rc=$rc"; cat "$W/stage-$stage.out"
  fi

  if "$AV" check "$W/vault" >"$W/check-$stage.out" 2>&1; then
    ok "recovery check after $stage"
  else
    bad "recovery check after $stage"; cat "$W/check-$stage.out"
  fi
done

# ---- Random-timing external kill -9 rounds ----
for round in $(seq 1 20); do
  spec="$W/r$round.spec"
  : > "$spec"
  for k in 0 1 2; do
    tag="r${round}-${k}"
    head -c $((4096 * (1 + (round + k) % 4))) /dev/urandom > "$W/payloads/$tag.bin"
    echo "PUT kill/$tag.bin $W/payloads/$tag.bin" >> "$spec"
    echo "RENAME kill/$tag.bin kill/$tag.mv" >> "$spec"
  done

  "$AV" publish "$W/vault" --spec "$spec" >"$W/r$round.out" 2>&1 &
  pid=$!
  # Kill anywhere between ~10ms and ~50ms after launch (process startup plus
  # commit window). Some rounds land before commit, some after completion.
  sleep "0.0$((RANDOM % 41 + 10))"
  kill -9 "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true

  if "$AV" check "$W/vault" >"$W/rcheck-$round.out" 2>&1; then
    :
  else
    bad "integrity check after random kill round $round"
    cat "$W/rcheck-$round.out"
  fi
done
ok "20 random-timing kill -9 rounds: every reopen passed integrity check"

# ---- Functional smoke on a fresh vault ----
V="$W/smoke-vault"
"$AV" init "$V" >/dev/null
printf 'hello-asset-bytes-0123456789' > "$W/known.txt"
cat > "$W/smoke-rename.spec" <<EOF
PUT smoke/a.txt $W/known.txt
RENAME smoke/a.txt smoke/b.txt
DELETE smoke/doomed.txt
EOF
# The DELETE references a missing name -> this spec must be rejected atomically
# (nothing committed). First verify rejection, then a valid rename-only batch.
if "$AV" publish "$V" --spec "$W/smoke-rename.spec" >"$W/smoke-bad.out" 2>&1; then
  bad "batch with delete of missing name should fail"
else
  ok "invalid batch rejected (no partial publish)"
fi
cat > "$W/smoke-rename2.spec" <<EOF
PUT smoke/a.txt $W/known.txt
RENAME smoke/a.txt smoke/b.txt
EOF
"$AV" publish "$V" --spec "$W/smoke-rename2.spec" >/dev/null

if "$AV" cat "$V" smoke/b.txt 2>/dev/null | cmp -s - "$W/known.txt"; then
  ok "renamed asset bytes identical"
else
  bad "renamed asset content mismatch"
fi
if "$AV" get "$V" smoke/a.txt >/dev/null 2>&1; then
  bad "old name still resolves after rename"
else
  ok "old name absent after rename"
fi

# Prefix pagination with cursor across 12 files.
: > "$W/pages.spec"
for i in $(seq 0 11); do
  n=$(printf "%02d" "$i")
  printf 'page-%s' "$n" > "$W/page$n.txt"
  echo "PUT smoke/page_$n.txt $W/page$n.txt" >> "$W/pages.spec"
done
"$AV" publish "$V" --spec "$W/pages.spec" >/dev/null

first=$("$AV" list "$V" --prefix smoke/ --limit 5 2>"$W/cursor.err" | wc -l | tr -d ' ')
cursor=$(sed -n 's/^next_cursor=//p' "$W/cursor.err" | head -1)
[ "$first" = "5" ] && [ -n "$cursor" ] && ok "first prefix page has 5 items + cursor" || {
  bad "first page pagination (got $first items, cursor='$cursor')"; }
rest=$("$AV" list "$V" --prefix smoke/ --cursor "$cursor" --limit 100 | wc -l | tr -d ' ')
# smoke/ contains b.txt + page_00..11 = 13; first page (sorted) is page_00..04?
# byte order: page_00..page_11 then b.txt ('p' < 'b'? no: 'b'=98 < 'p'=112, so
# b.txt sorts FIRST). First 5 = b.txt,page_00..03; rest = page_04..11 = 8.
[ "$rest" = "8" ] && ok "cursor page returns remaining 8 items" || bad "cursor page count=$rest (want 8)"

# GC + check on the smoke vault.
"$AV" gc "$V" --keep-recent 2 >/dev/null
"$AV" check "$V" >/dev/null 2>&1 && ok "check after gc" || bad "check after gc"

if [ "$FAIL" -ne 0 ]; then
  echo "[cli-crash] RESULT: FAIL" >&2
  exit 1
fi
echo "[cli-crash] RESULT: PASS"
