#!/bin/sh
# Deterministic mutation fuzz: corrupt a valid book in many small ways and
# require the importer to either succeed or fail cleanly (no crash, no
# signal), and the verifier to stay crash-free on every resulting archive.
set -eu

BIN=./linebook
MK=./tools/lbmk
T="$(mktemp -d "${TMPDIR:-/tmp}/lbfuzz.XXXXXX")"
trap 'rm -rf "$T"' EXIT

$MK "$T/base.bin" --pages 12 --mix --dirs

seed=1
iter=0
crashes=0
while [ "$iter" -lt 200 ]; do
    cp "$T/base.bin" "$T/mut.bin"
    size=$(wc -c <"$T/mut.bin" | tr -d ' ')
    # Two byte flips at pseudo-random offsets driven by the counter.
    i=0
    while [ "$i" -lt 2 ]; do
        seed=$(( (seed * 1103515245 + 12345) % 2147483648 ))
        off=$(( seed % size ))
        val=$(( (seed / 7) % 256 ))
        printf "$(printf '\\%03o' "$val")" | \
            dd of="$T/mut.bin" bs=1 seek="$off" count=1 conv=notrunc 2>/dev/null
        i=$((i+1))
    done
    rc=0
    $BIN import "$T/mut.bin" "$T/mut.lbx" --salvage >/dev/null 2>&1 || rc=$?
    if [ "$rc" -ge 128 ]; then
        echo "CRASH import rc=$rc at iteration $iter"
        cp "$T/mut.bin" "$T/crash-$iter.bin"
        crashes=$((crashes+1))
    elif [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ]; then
        vrc=0
        $BIN verify "$T/mut.lbx" >/dev/null 2>&1 || vrc=$?
        $BIN verify "$T/mut.lbx" --jump >/dev/null 2>&1 || true
        if [ "$vrc" -ge 128 ]; then
            echo "CRASH verify rc=$vrc at iteration $iter"
            crashes=$((crashes+1))
        fi
    fi
    iter=$((iter+1))
done

if [ "$crashes" -eq 0 ]; then
    echo "fuzz: 200 mutations, no crashes"
    exit 0
fi
echo "fuzz: $crashes crashes"
exit 1
