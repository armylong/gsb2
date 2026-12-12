# membrane-solver 验证报告

生成时间(UTC): 2026-12-12T01:11:15Z
平台: Darwin 27.2.0 (arm64)

## 硬检查

- ✅ **c++ selftest (Navier/reciprocity/phase/singular isolation)** — === selftest: 22/22 checks passed in 0.07 s ===; rc=0
- ✅ **uniform window vs Navier series <= 0.5%** — worst=0.0712% at (47.0, 'center') (threshold 0.5%)
- ✅ **reciprocity H(p,q) == H(q,p) on uniform window** — relative complex difference=6.126e-16
- ✅ **global force phase +37 deg rotates response exactly** — complex ratio error=4.076e-16, measured shift=37.000000 deg
- ✅ **force amplitude scaling is linear** — relative error=0.000e+00
- ✅ **two-peak probes vs fine grid <= 0.5% (field-max scale)** — worst=0.2892% at [58.6, 'load_left', 'o2'] over 576 values
- ✅ **two nearby peaks (57.3/62.7 Hz) with valley (60.0 Hz)** — |W(s1)| peak1=4.9706e-03 valley=2.4652e-03 peak2=4.9643e-03 (peak/valley 2.02/2.01)
- ✅ **edge sensor phase reverses between the two peaks (>90 deg)** — ce2 phase 83.5deg -> -130.0deg (shortest delta 146.5deg)
- ✅ **opposite-phase readings across adjacent windows at valley** — s1-vs-s2 phase separation=114.0 deg
- ✅ **two load directions are mirror-equivalent (independent loading)** — worst mirrored complex rel difference=6.815e-13
- ✅ **six-window batch counts 60x2x800 = 96000 rows + 600 pair rows** — summary freqs=60 ok=60 failed=0 rows=96000 pairs=600
- ✅ **six-window batch peak RSS <= 512 MiB** — self-reported=46.5 MiB, /usr/bin/time=45.9 MiB, elapsed=3.7s, nDof=12834
- ✅ **unsolvable frequencies marked, batch completes (exit 0)** — rc=0, statuses=['factorization_failed', 'factorization_failed', 'factorization_failed']
- ✅ **--strict returns exit code 3 when frequencies failed** — rc=3
- ✅ **one bad frequency is isolated; later frequencies still solved** — statuses=['ok', 'exception', 'ok'], rows=2
- ✅ **eigen subcommand lists modes (extra sweep-analysis tool)** — 

## 旁证/软检查

- ✅ independent FD reference cross-check (multi-material) — worst normalized vs FD h=0.0025 = 5.42% (informational gate 6%)

## 关键数值

- Navier 解析对照最坏归一化偏差: 0.0712%
- 双峰样本 vs 细网格参考: 最坏 0.2892% (闸门 0.5%, 576 个复位移值)
- 独立 FD 参考跨方法对照: 最坏 5.4203%
- 六窗批次: 96000 行结果 + 600 对读数, 峰值 RSS 46.5 MiB (外部测量 45.9 MiB), 3.7 s, 12834 DOF
- 互易相对差: 6.13e-16; 相位误差: 4.08e-16
