"""确定性随机工具.

所有随机性都由固定主种子派生, 不触碰全局 random 状态,
保证任何机器、任何时刻运行结果逐位一致.
"""

MASK64 = (1 << 64) - 1


def fmix64(x):
    """murmur3 64 位最终混合器.

    雪崩效应良好 (输入任意比特变化都会以 ~1/2 概率翻转每个输出比特),
    用作草图的哈希函数。缺陷版草图故意不使用它, 以演示弱哈希的危害。
    """
    x &= MASK64
    x ^= x >> 33
    x = (x * 0xFF51AFD7ED558CCD) & MASK64
    x ^= x >> 33
    x = (x * 0xC4CEB9FE1A85EC53) & MASK64
    x ^= x >> 33
    return x


def derive_seed(master, tag):
    """由主种子与整数标签派生一个独立的 64 位子种子."""
    return fmix64((master ^ ((tag + 1) * 0x9E3779B97F4A7C15)) & MASK64)
