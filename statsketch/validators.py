"""统计不变量自动验收器.

每项不变量对缺陷版与修复版各跑一次, 输出 CheckResult:
  1. 卡方均匀性检验        — 无权蓄水池包含概率是否恒为 k/n
  2. 权重比例无偏性检验    — 加权抽样包含概率是否精确正比于权重
  3. 极端偏斜权重检验      — 最大/最小权重相差 1e6 倍时仍成立
  4. 顺序置换不变性检验    — 升序/降序/周期交错/随机打乱四种输入顺序下
                            包含概率分布必须一致
  5. 跨分片可合并性检验    — 基数草图合并结果必须与单块草图逐位一致,
                            且误差分布无单边漂移 (符号检验)
  6. 频率草图可合并性检验  — 合并结果必须与单块草图逐格相等
"""

import random
from dataclasses import dataclass

from . import MASTER_SEED
from .rngutil import derive_seed
from .samplers import (
    BuggyReservoir,
    BuggyWeightedReservoir,
    FixedReservoir,
    FixedWeightedReservoir,
)
from .sketches import (
    BuggyCountMinSketch,
    BuggyKMVSketch,
    CountMinSketch,
    KMVSketch,
)
from .statsutil import (
    chi2_gof,
    deep_sizeof,
    fmt_bytes,
    fmt_p,
    quantile,
    sign_test_p,
)

P_THRESHOLD = 1e-4          # 卡方检验合格阈值
PERM_MAX_DEV = 0.025        # 顺序置换检验: 跨顺序包含频率最大允许偏差


@dataclass
class CheckResult:
    group: str
    variant: str
    statistic: str
    p_value: str
    quantiles: str
    memory: str
    ok: bool

    @property
    def verdict(self):
        return "PASS" if self.ok else "FAIL"


# ---------------------------------------------------------------- 抽样辅助

def _unweighted_counts(cls, n, k, order, trials, tag):
    """对给定到达顺序重复 trials 次独立试验, 统计每个元素的入选次数."""
    counts = [0] * len(order)
    for t in range(trials):
        s = cls(k, derive_seed(MASTER_SEED + tag, t))
        for x in order:
            s.add(x)
        for x in s.sample():
            counts[x] += 1
    return counts, s


def _weighted_counts(cls, weights, trials, tag):
    """k=1 加权蓄水池独立重复试验, 统计每个元素的入选次数."""
    counts = [0] * len(weights)
    ws = list(weights)
    for t in range(trials):
        s = cls(1, derive_seed(MASTER_SEED + tag, t))
        for i, w in enumerate(ws):
            s.add(i, w)
        counts[s.sample()[0]] += 1
    return counts, s


# ---------------------------------------------------------------- 检验 1

def check_unweighted_uniformity(quick=False):
    """无权蓄水池: 包含概率均匀性卡方检验 (H0: 每个元素 P(入选)=k/n)."""
    n, k = 60, 6
    trials = 6000 if quick else 20000
    group = "1.无权蓄水池包含概率均匀性(卡方)"
    out = []
    for cls in (BuggyReservoir, FixedReservoir):
        counts, last = _unweighted_counts(cls, n, k, list(range(n)), trials, 11)
        stat, p, df = chi2_gof(counts, [trials * k / n] * n)
        freqs = sorted(c / trials for c in counts)
        out.append(CheckResult(
            group=group, variant=cls.NAME,
            statistic="χ²=%.1f (df=%d)" % (stat, df),
            p_value=fmt_p(p),
            quantiles="包含频率min/p50/max=%.4f/%.4f/%.4f (期望%.4f)" % (
                freqs[0], quantile(freqs, 0.5), freqs[-1], k / n),
            memory=fmt_bytes(deep_sizeof(last)),
            ok=p > P_THRESHOLD))
    return out


# ---------------------------------------------------------------- 检验 2

def check_weighted_proportionality(quick=False):
    """加权蓄水池: 包含概率精确正比于权重 (k=1, H0: P_i = w_i/Σw)."""
    weights = [float(i) for i in range(1, 11)]
    trials = 12000 if quick else 40000
    group = "2.加权抽样权重比例无偏性(卡方)"
    sumw = sum(weights)
    out = []
    for cls in (BuggyWeightedReservoir, FixedWeightedReservoir):
        counts, last = _weighted_counts(cls, weights, trials, 22)
        expected = [trials * w / sumw for w in weights]
        stat, p, df = chi2_gof(counts, expected)
        ratios = sorted(c / e for c, e in zip(counts, expected))
        out.append(CheckResult(
            group=group, variant=cls.NAME,
            statistic="χ²=%.1f (df=%d)" % (stat, df),
            p_value=fmt_p(p),
            quantiles="实测/期望比例 min/p50/max=%.3f/%.3f/%.3f" % (
                ratios[0], quantile(ratios, 0.5), ratios[-1]),
            memory=fmt_bytes(deep_sizeof(last)),
            ok=p > P_THRESHOLD))
    return out


# ---------------------------------------------------------------- 检验 3

def check_extreme_skew(quick=False):
    """极端偏斜权重: 最大/最小权重相差 1e6 倍时的比例无偏性.

    分组聚合卡方 (重 w=1 ×2, 中 w=1e-3 ×8, 微 w=1e-6 ×300),
    微量元素单独期望频次太低, 聚合成组后仍有可测期望计数。
    """
    weights = [1.0, 1.0] + [1e-3] * 8 + [1e-6] * 300
    group_of = [0] * 2 + [1] * 8 + [2] * 300
    trials = 30000 if quick else 60000
    group = "3.极端偏斜权重(1e6倍)比例无偏性"
    sumw = sum(weights)
    gnames = ["重(w=1)", "中(w=1e-3)", "微(w=1e-6)"]
    out = []
    for cls in (BuggyWeightedReservoir, FixedWeightedReservoir):
        counts, last = _weighted_counts(cls, weights, trials, 33)
        gobs = [0, 0, 0]
        for c, g in zip(counts, group_of):
            gobs[g] += c
        gexp = []
        for g in range(3):
            gw = sum(w for w, gg in zip(weights, group_of) if gg == g)
            gexp.append(trials * gw / sumw)
        stat, p, df = chi2_gof(gobs, gexp)
        out.append(CheckResult(
            group=group, variant=cls.NAME,
            statistic="χ²=%.1f (df=%d)" % (stat, df),
            p_value=fmt_p(p),
            quantiles="组计数观测/期望: " + "; ".join(
                "%s %d/%.1f" % (gnames[g], gobs[g], gexp[g]) for g in range(3)),
            memory=fmt_bytes(deep_sizeof(last)),
            ok=p > P_THRESHOLD))
    return out


# ---------------------------------------------------------------- 检验 4

def check_permutation_invariance(quick=False):
    """顺序置换不变性: 同一批元素按升序/降序/周期交错/随机打乱到达,
    包含概率分布必须一致 (各顺序分别过卡方, 且跨顺序频率偏差有界)."""
    n, k = 80, 8
    trials = 2500 if quick else 8000
    base = list(range(n))
    shuffled = random.Random(derive_seed(MASTER_SEED + 44, 0)).sample(base, n)
    orders = [
        ("升序", list(base)),
        ("降序", list(reversed(base))),
        ("周期交错", sorted(base, key=lambda i: (i % 8, i))),
        ("随机打乱", shuffled),
    ]
    group = "4.顺序置换不变性(升/降/周期/打乱)"
    out = []
    for cls in (BuggyReservoir, FixedReservoir):
        per_order = []
        last = None
        for oi, (oname, order) in enumerate(orders):
            counts, last = _unweighted_counts(cls, n, k, order, trials, 55 + oi)
            stat, p, df = chi2_gof(counts, [trials * k / n] * n)
            per_order.append((oname, [c / trials for c in counts], p))
        min_p = min(p for _, _, p in per_order)
        max_dev = max(
            max(fr[i] for _, fr, _ in per_order)
            - min(fr[i] for _, fr, _ in per_order)
            for i in range(n))
        ok = min_p > P_THRESHOLD and max_dev < PERM_MAX_DEV
        out.append(CheckResult(
            group=group, variant=cls.NAME,
            statistic="跨序最大频率偏差=%.4f (阈值%.3f)" % (max_dev, PERM_MAX_DEV),
            p_value=fmt_p(min_p),
            quantiles="各序χ²p: " + ", ".join(
                "%s=%s" % (nm, fmt_p(p)) for nm, _, p in per_order),
            memory=fmt_bytes(deep_sizeof(last)),
            ok=ok))
    return out


# ---------------------------------------------------------------- 检验 5

def check_cardinality_merge(quick=False):
    """基数草图跨分片可合并性.

    强不变量: 合并草图必须与单块草图逐位一致 (signature 相等);
    统计不变量: 合并估计误差中位数有界且无单边漂移 (符号检验)。
    """
    distinct, k = 20000, 256
    trials = 8 if quick else 40
    group = "5.基数草图跨分片可合并性"
    events_base = [i for i in range(distinct) for _ in range(1 + (i % 3))]
    out = []
    for cls in (BuggyKMVSketch, KMVSketch):
        rel_mono, rel_merged = [], []
        n_identical = 0
        n_over = 0
        last = None
        for t in range(trials):
            ev = list(events_base)
            random.Random(derive_seed(MASTER_SEED + 66, t)).shuffle(ev)
            hseed = derive_seed(MASTER_SEED + 67, t)
            mono, s1, s2 = cls(k, hseed), cls(k, hseed), cls(k, hseed)
            for idx, x in enumerate(ev):
                mono.add(x)
                (s1 if idx % 2 == 0 else s2).add(x)
            merged = s1.merge(s2)
            est_m, est_x = mono.estimate(), merged.estimate()
            rel_mono.append((est_m - distinct) / distinct)
            rel_merged.append((est_x - distinct) / distinct)
            if merged.signature() == mono.signature():
                n_identical += 1
            if est_x > distinct:
                n_over += 1
            last = mono
        abs_rel = sorted(abs(r) for r in rel_merged)
        sign_p = sign_test_p(n_over, trials)
        ok = (n_identical == trials
              and quantile(abs_rel, 0.5) < 0.10
              and sign_p > 0.01)
        out.append(CheckResult(
            group=group, variant=cls.NAME,
            statistic="合并==单块: %d/%d; 合并低估率=%.2f" % (
                n_identical, trials, 1.0 - n_over / trials),
            p_value=fmt_p(sign_p),
            quantiles="合并|相对误差|p50=%.3f p95=%.3f; 单块p50=%.3f" % (
                quantile(abs_rel, 0.5), quantile(abs_rel, 0.95),
                quantile([abs(r) for r in rel_mono], 0.5)),
            memory=fmt_bytes(deep_sizeof(last)),
            ok=ok))
    return out


# ---------------------------------------------------------------- 检验 6

def check_frequency_merge(quick=False):
    """频率草图跨分片可合并性.

    强不变量: 合并草图与单块草图逐格相等 (max|Δ|=0);
    统计不变量: Top 高频项估计无系统性单边低估。
    """
    distinct, events = 3000, 120000
    d, w = 5, 2048
    trials = 1 if quick else 2
    top_n = 100
    group = "6.频率草图跨分片可合并性"
    zipf_w = [1.0 / (i ** 1.05) for i in range(1, distinct + 1)]
    cum = []
    acc = 0.0
    for x in zipf_w:
        acc += x
        cum.append(acc)
    out = []
    for cls in (BuggyCountMinSketch, CountMinSketch):
        max_diff = 0
        mono_rel_all = []
        under = 0
        total_top = 0
        last = None
        for t in range(trials):
            rng = random.Random(derive_seed(MASTER_SEED + 77, t))
            ev = rng.choices(range(distinct), cum_weights=cum, k=events)
            seed = derive_seed(MASTER_SEED + 78, t)
            mono, s1, s2 = cls(d, w, seed), cls(d, w, seed), cls(d, w, seed)
            true_counts = {}
            for idx, x in enumerate(ev):
                mono.add(x)
                (s1 if idx % 2 == 0 else s2).add(x)
                true_counts[x] = true_counts.get(x, 0) + 1
            merged = s1.merge(s2)
            max_diff = max(max_diff, mono.max_abs_diff(merged))
            top = sorted(true_counts, key=true_counts.get, reverse=True)[:top_n]
            for x in top:
                c = true_counts[x]
                mono_rel_all.append(abs(mono.query(x) - c) / c)
                if merged.query(x) < c:
                    under += 1
            total_top += len(top)
            last = mono
        ok = max_diff == 0 and quantile(mono_rel_all, 0.95) < 0.8
        out.append(CheckResult(
            group=group, variant=cls.NAME,
            statistic="max|合并-单块|=%d; Top%d低估率=%.2f" % (
                max_diff, top_n, under / total_top),
            p_value="—",
            quantiles="单块|相对误差|p50=%.3f p95=%.3f" % (
                quantile(mono_rel_all, 0.5), quantile(mono_rel_all, 0.95)),
            memory=fmt_bytes(deep_sizeof(last)),
            ok=ok))
    return out


ALL_CHECKS = [
    check_unweighted_uniformity,
    check_weighted_proportionality,
    check_extreme_skew,
    check_permutation_invariance,
    check_cardinality_merge,
    check_frequency_merge,
]
