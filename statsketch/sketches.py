"""基数/频率草图: 缺陷版与修复版.

所有实现内存均有界 (KMV: O(k), Count-Min: O(d*w)), 与流长无关。

缺陷版埋藏的错误:
  1. BuggyKMVSketch       — 单块估计完全正常, 但合并两个分片时保留了
                            k 个*最大*哈希而非 k 个最小, 合并后基数估计
                            系统性单边暴跌。
  2. BuggyCountMinSketch  — (a) 所有行共享同一个哈希种子, 行间完全相关,
                            min 去噪失效; (b) 合并时逐格取 max 而非求和,
                            合并后高频项计数系统性单边低估。

修复版:
  3. KMVSketch            — k 个最小哈希 (KMV), 合并 = 哈希集并集保留 k 最小,
                            与单块草图逐位一致 (可交换、可结合、幂等)。
  4. CountMinSketch       — 独立行哈希 + 逐格求和合并, 合并结果与单块
                            草图逐格相等。
"""

import heapq

from .rngutil import MASK64, derive_seed, fmix64


class KMVSketch:
    """修复版基数草图 (K Minimum Values).

    估计量: 不同哈希数 < k 时为精确计数; 否则 (k-1)/theta,
    theta 为第 k 小哈希值 (归一化到 [0,1))。相对误差标准差 ≈ 1/sqrt(k-2)。
    """

    NAME = "修复版: KMV 并集合并"

    def __init__(self, k=256, seed=0):
        self.k = k
        self.seed = seed
        self._heap = []  # 最大堆 (存负值), 维护 k 个最小哈希
        self._seen = set()

    def _add_hash(self, h):
        if h in self._seen:
            return
        if len(self._heap) < self.k:
            self._seen.add(h)
            heapq.heappush(self._heap, -h)
        elif h < -self._heap[0]:
            self._seen.remove(-self._heap[0])
            self._seen.add(h)
            heapq.heapreplace(self._heap, -h)

    def add(self, item):
        self._add_hash(fmix64((item ^ self.seed) & MASK64))

    def estimate(self):
        if len(self._heap) < self.k:
            return float(len(self._heap))
        theta = (-self._heap[0]) / 2.0 ** 64
        return (self.k - 1) / theta

    def merge(self, other):
        """合并 = 哈希集并集保留 k 个最小值 (与单块草图逐位一致)."""
        if (self.k, self.seed) != (other.k, other.seed):
            raise ValueError("sketch 参数不一致, 不可合并")
        out = type(self)(self.k, self.seed)
        for h in self._seen | other._seen:
            out._add_hash(h)
        return out

    def signature(self):
        """草图内容指纹, 用于检验合并结果与单块草图是否逐位一致."""
        return frozenset(self._seen)


class BuggyKMVSketch(KMVSketch):
    """缺陷版基数草图: 合并时保留 k 个*最大*哈希.

    单块估计与修复版完全一致 (缺陷只在合并路径上),
    合并后 theta 接近 1, 估计值暴跌至 ~k, 系统性单边低估。
    """

    NAME = "缺陷版: 合并保留最大k个哈希"

    def merge(self, other):
        if (self.k, self.seed) != (other.k, other.seed):
            raise ValueError("sketch 参数不一致, 不可合并")
        out = BuggyKMVSketch(self.k, self.seed)
        # 缺陷: 方向写反, 保留了最大的 k 个哈希
        for h in sorted(self._seen | other._seen, reverse=True)[: self.k]:
            out._add_hash(h)
        return out


class CountMinSketch:
    """修复版频率草图 (Count-Min).

    d 行独立哈希, 点查询取各行最小值; 合并 = 逐格求和,
    与单块草图逐格相等 (流的结合律)。
    """

    NAME = "修复版: 独立行哈希+求和合并"

    def __init__(self, d=5, w=2048, seed=0):
        self.d = d
        self.w = w
        self.seed = seed
        self.seeds = [derive_seed(seed, r) for r in range(d)]
        self.table = [[0] * w for _ in range(d)]
        self.total = 0

    def _bucket(self, r, item):
        return fmix64((item ^ self.seeds[r]) & MASK64) % self.w

    def add(self, item, c=1):
        self.total += c
        for r in range(self.d):
            self.table[r][self._bucket(r, item)] += c

    def query(self, item):
        return min(self.table[r][self._bucket(r, item)] for r in range(self.d))

    def merge(self, other):
        """合并 = 逐格求和 (与单块草图逐格相等)."""
        if (self.d, self.w, self.seed) != (other.d, other.w, other.seed):
            raise ValueError("sketch 参数不一致, 不可合并")
        out = type(self)(self.d, self.w, self.seed)
        out.table = [
            [a + b for a, b in zip(ra, rb)]
            for ra, rb in zip(self.table, other.table)
        ]
        out.total = self.total + other.total
        return out

    def max_abs_diff(self, other):
        """与另一个同参数草图的最大逐格绝对差."""
        return max(
            abs(a - b)
            for ra, rb in zip(self.table, other.table)
            for a, b in zip(ra, rb)
        )


class BuggyCountMinSketch(CountMinSketch):
    """缺陷版频率草图: 行哈希共享同一种子 + 合并逐格取 max."""

    NAME = "缺陷版: 共享行哈希+max合并"

    def __init__(self, d=5, w=2048, seed=0):
        super().__init__(d, w, seed)
        # 缺陷1: 所有行用同一个哈希, 行间完全相关, min 去噪失效
        self.seeds = [self.seeds[0]] * d

    def merge(self, other):
        if (self.d, self.w, self.seed) != (other.d, other.w, other.seed):
            raise ValueError("sketch 参数不一致, 不可合并")
        out = BuggyCountMinSketch(self.d, self.w, self.seed)
        # 缺陷2: 合并取逐格 max 而非求和, 高频项被系统性低估
        out.table = [
            [max(a, b) for a, b in zip(ra, rb)]
            for ra, rb in zip(self.table, other.table)
        ]
        out.total = max(self.total, other.total)
        return out
