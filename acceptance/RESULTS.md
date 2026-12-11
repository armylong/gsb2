# Weigh-slip importer — acceptance results

Generated 2026-12-11 on Node v22.23.5.

Run: `node --expose-gc acceptance/run-acceptance.js --full`

| check | result | detail |
| --- | --- | --- |
| fixture: every byte split reproduces the reference | PASS | 775 split points, 0 mismatches |
| fixture: 7 records delivered, 3 diagnostics, 1 half slip at EOF | PASS | 7 records / 3 diagnostics |
| fixture: raw newline + fake field line stays inside SY-0004 note | PASS | netWeight=2.5 |
| fixture: END inside quoted note does not terminate the slip | PASS | note bytes=22 |
| fixture: record position is a byte offset that slices back to the record | PASS | 2..145 |
| generated 2 MB: byte-at-a-time equals single push | PASS | 2350828 one-byte pushes |
| generated 2 MB: 200 random multi-splits equal single push | PASS | deterministic PRNG cuts |
| generated stream: exactly one half-slip diagnostic at EOF | PASS | at byte 1826909 |
| memory 64 MB: live heap delta within 24 MB | PASS | +8.11 MB over 65 MB input, 1663 records, 25.7 MB/s |
| memory 64 MB: at most one half-slip diagnostic | PASS | 1 diagnostics |
| memory 512 MB: live heap delta within 24 MB | PASS | +8.10 MB over 512 MB input, 13119 records, 24.9 MB/s |
| memory 512 MB: at most one half-slip diagnostic | PASS | 1 diagnostics |

## Representative fixture output

`fixtures/messy-stream.wslip` -> records and diagnostics (abridged notes):

| seq | id | netWeight | unit | note | endReason | position |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | SY-0001 | 1234.56 | kg | 第一行：称量正常⏎第二行 "复核" 通过⏎第三行：含中文与原始换行 | terminator | 2..145 |
| 2 | SY-0002 | 1234.56 | kg | 普通备注 | terminator | 146..211 |
| 3 | SY-0003 | 1000.00 | kg | 连续短记录之一 | terminator | 212..286 |
| 4 | SY-0004 | 2.5 | g | 这一条的备注跨行⏎并且下一行看起来像字段：⏎净重=9.99⏎但它是备注的一部分⏎ | terminator | 287..438 |
| 5 | SY-0005 | 0.001 | kg | 备注里出现结束词也不结束⏎END⏎仍在引号内 | terminator | 439..547 |
| 6 | SY-0006 | 0.000 | kg |  | terminator | 548..599 |
| 7 | SY-0007 | 7 | kg | 未知字段被跳过，不影响本单 | terminator | 600..696 |

| diag seq | code | position | reason |
| --- | --- | --- | --- |
| 1 | unknown-field | 615..626 |  |
| 2 | invalid-net-weight | 712..725 | bad-integer |
| 3 | incomplete-record | 740..774 | missing-end-marker |

## Memory

Live heap delta after forced GC, caller discarding all records. Limit 24 MB.

| case | input | records | live heap delta | throughput |
| --- | --- | --- | --- | --- |
| memory 64 MB | 65 MB | 1663 | +8.11 MB | 25.7 MB/s |
| memory 512 MB | 512 MB | 13119 | +8.10 MB | 24.9 MB/s |

Overall: **PASS**
