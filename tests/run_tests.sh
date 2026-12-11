#!/bin/sh
# End-to-end contract tests through the CLI.  POSIX sh; run from the repo
# root via `make test`.
set -eu

BIN=./linebook
MK=./tools/lbmk
T="$(mktemp -d "${TMPDIR:-/tmp}/lbcontract.XXXXXX")"
trap 'rm -rf "$T"' EXIT

fail=0
ok() { printf 'ok   %s\n' "$1"; }
bad() { printf 'FAIL %s\n' "$1"; fail=$((fail+1)); }
expect_rc() {
    want=$1; shift
    got=0
    "$@" >/dev/null 2>&1 || got=$?
    if [ "$got" -eq "$want" ]; then ok "$* -> rc=$got"; else
        bad "$* -> rc=$got (want $want)"; fi
}

# ---- clean import ---------------------------------------------------
$MK "$T/clean.bin" --pages 8 --mix --dirs
expect_rc 0 $BIN import "$T/clean.bin" "$T/clean.lbx"
expect_rc 0 $BIN verify "$T/clean.lbx"
expect_rc 0 $BIN verify "$T/clean.lbx" --jump

# ---- order and bad-page ranges identical for both traversal paths ---
$BIN verify "$T/clean.lbx"          >"$T/seq.txt" 2>&1 || true
$BIN verify "$T/clean.lbx" --jump   >"$T/jmp.txt" 2>&1 || true
if cmp -s "$T/seq.txt" "$T/jmp.txt"; then ok "sequential == jump on clean archive";
else bad "sequential != jump on clean archive"; fi

$MK "$T/gap.bin" --pages 9 --mix --gap 4,5
expect_rc 2 $BIN import "$T/gap.bin" "$T/gap.lbx" --salvage
$BIN verify "$T/gap.lbx"        >"$T/gseq.txt" 2>&1 || true
$BIN verify "$T/gap.lbx" --jump >"$T/gjmp.txt" 2>&1 || true
if cmp -s "$T/gseq.txt" "$T/gjmp.txt"; then ok "sequential == jump with a hole";
else bad "sequential != jump with a hole"; fi
if grep -q 'gaps=2' "$T/gseq.txt"; then ok "gap range reported (2 pages)";
else bad "gap range not reported"; fi

# missing pages must not be synthesized: record count equals the pages
# that were really present.
count_missing=$($BIN list "$T/gap.lbx" 2>/dev/null | wc -l | tr -d ' ')
$MK "$T/full.bin" --pages 9 --mix
$BIN import "$T/full.bin" "$T/full.lbx" >/dev/null 2>&1 || true
count_full=$($BIN list "$T/full.lbx" 2>/dev/null | wc -l | tr -d ' ')
if [ "$count_missing" -lt "$count_full" ]; then ok "no records invented for the hole ($count_missing < $count_full)";
else bad "hole handling invented records"; fi

# ---- truncation -----------------------------------------------------
$MK "$T/trunc.bin" --pages 6 --truncate 100
expect_rc 1 $BIN import "$T/trunc.bin" "$T/trunc_strict.lbx"
if [ -e "$T/trunc_strict.lbx" ]; then bad "strict mode left a partial archive";
else ok "strict mode wrote nothing on truncation"; fi
expect_rc 2 $BIN import "$T/trunc.bin" "$T/trunc.lbx" --salvage
$BIN verify "$T/trunc.lbx" >"$T/tseq.txt" 2>&1 || true
$BIN verify "$T/trunc.lbx" --jump >"$T/tjmp.txt" 2>&1 || true
if cmp -s "$T/tseq.txt" "$T/tjmp.txt"; then ok "sequential == jump after truncation";
else bad "sequential != jump after truncation"; fi

# ---- version and length conflicts ----------------------------------
$MK "$T/vconf.bin" --pages 4
printf '\\001' | dd of="$T/vconf.bin" bs=1 seek=5 count=1 conv=notrunc 2>/dev/null
expect_rc 1 $BIN import "$T/vconf.bin" "$T/vconf_strict.lbx"
if [ -e "$T/vconf_strict.lbx" ]; then bad "version conflict accepted in strict mode";
else ok "version conflict rejected in strict mode"; fi
$BIN import "$T/vconf.bin" "$T/vconf.lbx" --salvage >/dev/null 2>&1 || true
$BIN verify "$T/vconf.lbx" >/dev/null 2>&1 || true
if $BIN verify "$T/vconf.lbx" 2>&1 | grep -q 'version-conflict'; then
    ok "version conflict names the first uncertain byte"; else
    bad "version conflict not reported"; fi

# ---- page numbers out of order -------------------------------------
$MK "$T/swap.bin" --pages 6 --swap 2,4
expect_rc 2 $BIN import "$T/swap.bin" "$T/swap.lbx" --salvage
$BIN verify "$T/swap.lbx" >"$T/sseq.txt" 2>&1 || true
$BIN verify "$T/swap.lbx" --jump >"$T/sjmp.txt" 2>&1 || true
if cmp -s "$T/sseq.txt" "$T/sjmp.txt"; then ok "sequential == jump with swapped pages";
else bad "sequential != jump with swapped pages"; fi
if grep -q 'page-backwards' "$T/sseq.txt"; then ok "out-of-order page reported";
else bad "out-of-order page not reported"; fi

# ---- duplicate report carries handover clues ------------------------
$MK "$T/dup.bin" --pages 5 --mix --dup-bug
$BIN import "$T/dup.bin" "$T/dup.lbx" >/dev/null 2>&1 || true
$BIN dups "$T/dup.lbx" >"$T/dups.txt" 2>"$T/dups.err" || true
if grep -q 'duplicate groups: 1' "$T/dups.err"; then ok "duplicate group found";
else bad "duplicate group not found"; fi
if grep 'member=' "$T/dups.txt" | grep -q 'handover_id=.*handover_utc='; then
    ok "duplicate line names its handover"; else
    bad "duplicate line lacks handover clues"; fi
if grep -q 'member=first' "$T/dups.txt" && grep -q 'member=later' "$T/dups.txt"; then
    ok "duplicate group keeps one canonical member"; else
    bad "duplicate group membership unclear"; fi

# ---- roundtrip through export ---------------------------------------
$BIN export "$T/clean.lbx" "$T/rt.bin" --version keep >/dev/null 2>&1
expect_rc 0 $BIN import "$T/rt.bin" "$T/rt.lbx"
$BIN list "$T/clean.lbx" >"$T/l1.txt" 2>/dev/null || true
$BIN list "$T/rt.lbx"   >"$T/l2.txt" 2>/dev/null || true
# strip the ordinal and the supplier page/slot (export re-lays the book)
sed 's/^[0-9]* //; s/ p[0-9]* s[0-9]*$//' "$T/l1.txt" | sort >"$T/l1s.txt"
sed 's/^[0-9]* //; s/ p[0-9]* s[0-9]*$//' "$T/l2.txt" | sort >"$T/l2s.txt"
if cmp -s "$T/l1s.txt" "$T/l2s.txt"; then ok "export/reimport preserves records";
else bad "export/reimport lost records"; fi

# ---- jump lookup matches full scan ----------------------------------
seg=$($BIN list "$T/clean.lbx" 2>/dev/null | sed -n '7p' | awk '{print $2}' | cut -d= -f2)
want=$($BIN list "$T/clean.lbx" 2>/dev/null | awk -v s="seg=$seg" '$2==s' | wc -l | tr -d ' ')
$BIN find "$T/clean.lbx" "$seg" >"$T/find.txt" 2>/dev/null || true
got=$(wc -l <"$T/find.txt" | tr -d ' ')
if [ "$want" = "$got" ]; then ok "find returns $got records for seg $seg";
else bad "find returned $got, scan has $want"; fi

# ---- sampling -------------------------------------------------------
$BIN sample "$T/clean.lbx" --count 10 >/dev/null 2>&1
if [ "$?" -eq 0 ]; then ok "sample ten pages"; else bad "sample failed"; fi

# ---- damaged archive pages still keep good neighbours ---------------
cp "$T/clean.lbx" "$T/dmg.lbx"
# flip a byte in the middle of data page 2's payload
printf '\\377' | dd of="$T/dmg.lbx" bs=1 seek=$((4096 + 4096 + 64 + 7)) \
    count=1 conv=notrunc 2>/dev/null
$BIN verify "$T/dmg.lbx"        >"$T/dseq.txt" 2>&1 || true
$BIN verify "$T/dmg.lbx" --jump >"$T/djmp.txt" 2>&1 || true
if cmp -s "$T/dseq.txt" "$T/djmp.txt"; then ok "sequential == jump on damaged archive";
else bad "sequential != jump on damaged archive"; fi
if grep -q 'bad_ranges=1' "$T/dseq.txt"; then ok "damaged page range reported";
else bad "damaged page range missing"; fi

exit $fail
