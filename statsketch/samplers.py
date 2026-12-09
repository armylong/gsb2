"""流式蓄水池抽样: 缺陷版与修复版.

所有实现内存均为 O(k), 与流长无关。

缺陷版埋藏的是工程中最常见的三类隐蔽错误:
  1. BuggyReservoir          — 接受概率 k/n 算对了, 但被替换的槽位由到达
                               序号决定 (n % k) 而非均匀随机。样本量看着对,
                               包含概率却既非均匀又强烈依赖到达顺序。
  2. BuggyWeightedReservoir  — 优先级键写成 u**w, 漏了 1/w 指数
                               (正确为 u**(1/w))。权重方向整个颠倒。

修复版:
  3. FixedReservoir          — 教科书算法 R。
  4. FixedWeightedReservoir  — A-Res (Efraimidis & Spirakis), 键取对数域
                               log(u)/w, 在最大/最小权重相差 1e6 倍时
                               也不会发生浮点下溢。
"""

import heapq
import math
import random


class BuggyReservoir:
    """缺陷版无权蓄水池: 确定性替换槽位."""

    NAME = "缺陷版: 接受率k/n正确但替换槽位=n%k"

    def __init__(self, k, seed):
        self.k = k
        self.n = 0
        self.res = []
        self.rng = random.Random(seed)

    def add(self, item):
        self.n += 1
        if len(self.res) < self.k:
            self.res.append(item)
        elif self.rng.random() * self.n < self.k:
            # 缺陷: 槽位由到达序号决定, 不是均匀随机槽位
            self.res[self.n % self.k] = item

    def sample(self):
        return list(self.res)


class FixedReservoir:
    """修复版无权蓄水池: 算法 R (Vitter). 每个元素包含概率恒为 k/n."""

    NAME = "修复版: 算法R 均匀随机槽位"

    def __init__(self, k, seed):
        self.k = k
        self.n = 0
        self.res = []
        self.rng = random.Random(seed)

    def add(self, item):
        self.n += 1
        if len(self.res) < self.k:
            self.res.append(item)
        else:
            j = self.rng.randrange(self.n)
            if j < self.k:
                self.res[j] = item

    def sample(self):
        return list(self.res)


class _WeightedBase:
    """加权蓄水池公共骨架: 维护优先级键最大的 k 个元素."""

    def __init__(self, k, seed):
        self.k = k
        self.n = 0
        self.rng = random.Random(seed)
        self._heap = []   # k > 1: (key, 序号, item) 最小堆
        self._best = None  # k == 1 快速路径: (key, item)

    def _key(self, rng, w):
        raise NotImplementedError

    def add(self, item, weight=1.0):
        self.n += 1
        key = self._key(self.rng, weight)
        if self.k == 1:
            if self._best is None or key > self._best[0]:
                self._best = (key, item)
        elif len(self._heap) < self.k:
            heapq.heappush(self._heap, (key, self.n, item))
        elif key > self._heap[0][0]:
            heapq.heapreplace(self._heap, (key, self.n, item))

    def sample(self):
        if self.k == 1:
            return [self._best[1]]
        return [it for _, _, it in self._heap]


class BuggyWeightedReservoir(_WeightedBase):
    """缺陷版加权蓄水池: 键 = u**w, 漏了 1/w 指数.

    k=1 时元素 i 被选中的精确概率为 1/(1 + w_i * Σ_{j≠i} 1/w_j),
    与正确的 w_i/Σw 严重偏离 (权重越大反而越难被选中)。
    """

    NAME = "缺陷版: 优先级键 u**w (漏1/w)"

    def _key(self, rng, w):
        return rng.random() ** w


class FixedWeightedReservoir(_WeightedBase):
    """修复版加权蓄水池: A-Res, 键 = log(u)/w (u**(1/w) 的对数域形式).

    对数域计算避免了 u**(1/w) 在权重极小 (如 1e-6) 时的浮点下溢,
    最大/最小权重相差 1e6 倍仍保持精确包含概率 w_i/Σw。
    """

    NAME = "修复版: A-Res 对数域键 log(u)/w"

    def _key(self, rng, w):
        u = 1.0 - rng.random()  # (0, 1], 避免 log(0)
        return math.log(u) / w
