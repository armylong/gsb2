// et/bigint.hpp — exact arbitrary-precision signed integers (64-bit limbs).
//
// Why this exists: the regression totals of a million-row stream are far
// outside 128-bit range once stored as exact fixed-point integers (§
// superacc.hpp).  Evaluating slope = Num/Den as an exact rational function of
// those integers makes split/merge/order/time-origin invariance *bit exact*.
//
// BigU : unsigned magnitude, little-endian 2^64 limbs, trimmed (empty == 0).
// BigS : sign in {-1,0,+1} plus magnitude.
//
// Operations: add, subtract (a>=b), compare, shifted compare/subtract,
// shifted add, multiply, bit length, top-bits extraction, rounded ratio.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace et {

typedef unsigned __int128 u128;
typedef __int128 i128;

inline int bitlen64(std::uint64_t v) {
    if (!v) return 0;
#if defined(__GNUC__) || defined(__clang__)
    return 64 - __builtin_clzll(v);
#else
    int n = 0; while (v) { ++n; v >>= 1; } return n;
#endif
}

class BigU {
public:
    std::vector<std::uint64_t> d; // little-endian, trimmed; empty == 0

    BigU() {}
    explicit BigU(std::uint64_t v) { if (v) d.push_back(v); }

    bool is_zero() const { return d.empty(); }
    void trim() { while (!d.empty() && d.back() == 0) d.pop_back(); }
    std::uint64_t limb(size_t i) const { return i < d.size() ? d[i] : 0; }

    int bitlen() const {
        if (d.empty()) return 0;
        return static_cast<int>((d.size() - 1) * 64) + bitlen64(d.back());
    }

    // this += x
    void add_to(const BigU& x) {
        if (x.d.size() > d.size()) d.resize(x.d.size(), 0);
        u128 carry = 0;
        size_t i = 0;
        for (; i < x.d.size(); ++i) {
            carry += static_cast<u128>(d[i]) + x.d[i];
            d[i] = static_cast<std::uint64_t>(carry);
            carry >>= 64;
        }
        for (; carry && i < d.size(); ++i) {
            carry += static_cast<u128>(d[i]);
            d[i] = static_cast<std::uint64_t>(carry);
            carry >>= 64;
        }
        if (carry) d.push_back(static_cast<std::uint64_t>(carry));
    }

    // this -= x; precondition this >= x.
    void sub_to(const BigU& x) {
        std::uint64_t borrow = 0;
        size_t i = 0;
        for (; i < x.d.size(); ++i) {
            i128 diff = static_cast<i128>(d[i]) - static_cast<i128>(x.d[i]) -
                        static_cast<i128>(borrow);
            if (diff < 0) { diff += (static_cast<i128>(1) << 64); borrow = 1; }
            else borrow = 0;
            d[i] = static_cast<std::uint64_t>(diff);
        }
        for (; borrow && i < d.size(); ++i) {
            if (d[i] == 0) d[i] = ~std::uint64_t(0);
            else { d[i] -= 1; borrow = 0; }
        }
        trim();
    }

    // this -= (b << j); precondition this >= (b << j).
    void sub_shifted(const BigU& b, int j) {
        if (b.is_zero()) return;
        if (j < 0) j = 0;
        size_t li = static_cast<size_t>(j >> 6);
        int sh = j & 63;
        size_t nw = b.d.size() + (sh ? 1 : 0);
        if (d.size() < li + nw) d.resize(li + nw, 0);
        std::uint64_t borrow = 0;
        for (size_t i = 0; i < nw; ++i) {
            std::uint64_t word;
            if (sh == 0) {
                word = b.limb(i);
            } else {
                word = (b.limb(i) << sh) | (i > 0 ? (b.limb(i - 1) >> (64 - sh)) : 0);
            }
            i128 diff = static_cast<i128>(d[li + i]) - static_cast<i128>(word) -
                        static_cast<i128>(borrow);
            if (diff < 0) { diff += (static_cast<i128>(1) << 64); borrow = 1; }
            else borrow = 0;
            d[li + i] = static_cast<std::uint64_t>(diff);
        }
        size_t idx = li + nw;
        for (; borrow && idx < d.size(); ++idx) {
            if (d[idx] == 0) d[idx] = ~std::uint64_t(0);
            else { d[idx] -= 1; borrow = 0; }
        }
        trim();
    }

    // this += (x << j)
    void add_shifted(const BigU& x, int j) {
        if (x.is_zero()) return;
        if (j < 0) j = 0;
        size_t li = static_cast<size_t>(j >> 6);
        int sh = j & 63;
        size_t nw = x.d.size() + (sh ? 1 : 0);
        if (d.size() < li + nw) d.resize(li + nw, 0);
        std::uint64_t carry = 0;
        for (size_t i = 0; i < nw; ++i) {
            std::uint64_t word;
            if (sh == 0) word = x.limb(i);
            else word = (x.limb(i) << sh) | (i > 0 ? (x.limb(i - 1) >> (64 - sh)) : 0);
            u128 sum = static_cast<u128>(d[li + i]) + word + carry;
            d[li + i] = static_cast<std::uint64_t>(sum);
            carry = static_cast<std::uint64_t>(sum >> 64);
        }
        size_t idx = li + nw;
        while (carry) {
            if (idx >= d.size()) d.resize(idx + 1, 0);
            u128 sum = static_cast<u128>(d[idx]) + carry;
            d[idx] = static_cast<std::uint64_t>(sum);
            carry = static_cast<std::uint64_t>(sum >> 64);
            ++idx;
        }
        trim();
    }

    // r = this << j
    BigU shifted(int j) const {
        BigU r;
        if (d.empty()) return r;
        if (j < 0) j = 0;
        size_t li = static_cast<size_t>(j >> 6);
        int sh = j & 63;
        r.d.assign(d.size() + li + 1, 0);
        for (size_t i = 0; i < d.size(); ++i) {
            r.d[i + li] |= d[i] << sh;
            if (sh) r.d[i + li + 1] |= d[i] >> (64 - sh);
        }
        r.trim();
        return r;
    }

    static int cmp(const BigU& a, const BigU& b) {
        if (a.d.size() != b.d.size()) return a.d.size() < b.d.size() ? -1 : 1;
        for (size_t i = a.d.size(); i-- > 0;)
            if (a.d[i] != b.d[i]) return a.d[i] < b.d[i] ? -1 : 1;
        return 0;
    }

    // Compare a with (b << j).  No allocation.
    static int cmp_shifted(const BigU& a, const BigU& b, int j) {
        if (j < 0) j = 0;
        if (b.is_zero()) return a.is_zero() ? 0 : 1;
        size_t li = static_cast<size_t>(j >> 6);
        int sh = j & 63;
        size_t n = std::max(a.d.size(), li + b.d.size() + 1);
        for (size_t wi = n; wi-- > 0;) {
            std::uint64_t wa = a.limb(wi);
            std::uint64_t wb;
            size_t base = wi - li;
            if (sh == 0) {
                wb = b.limb(base);
            } else {
                // base can underflow; guard.
                std::uint64_t lo = (wi > li) ? b.limb(wi - li - 1) >> (64 - sh) : 0;
                std::uint64_t hi = (wi >= li) ? b.limb(base) << sh : 0;
                wb = hi | lo;
            }
            if (wa != wb) return wa < wb ? -1 : 1;
        }
        return 0;
    }

    static void mul(const BigU& a, const BigU& b, BigU& r) {
        if (a.is_zero() || b.is_zero()) { r.d.clear(); return; }
        r.d.assign(a.d.size() + b.d.size() + 1, 0);
        for (size_t i = 0; i < a.d.size(); ++i) {
            u128 carry = 0;
            const std::uint64_t ai = a.d[i];
            for (size_t j = 0; j < b.d.size(); ++j) {
                u128 cur = static_cast<u128>(r.d[i + j]) + static_cast<u128>(ai) * b.d[j] + carry;
                r.d[i + j] = static_cast<std::uint64_t>(cur);
                carry = cur >> 64;
            }
            size_t k = i + b.d.size();
            while (carry) {
                u128 cur = static_cast<u128>(r.d[k]) + carry;
                r.d[k] = static_cast<std::uint64_t>(cur);
                carry = cur >> 64;
                ++k;
            }
        }
        r.trim();
    }

    // Extract up to 64 bits starting at bit pos.
    std::uint64_t extract(int pos, int n) const {
        if (n <= 0 || pos < 0) return 0;
        size_t limb = static_cast<size_t>(pos >> 6);
        int off = pos & 63;
        u128 v = 0;
        if (limb < d.size()) v = d[limb];
        if (limb + 1 < d.size()) v |= static_cast<u128>(d[limb + 1]) << 64;
        v >>= off;
        if (n >= 64) return static_cast<std::uint64_t>(v);
        return static_cast<std::uint64_t>(v) & ((std::uint64_t(1) << n) - 1);
    }

    // this += word << sh   (word is a 64-bit magnitude, sh >= 0)
    void add_word_shifted(std::uint64_t word, int sh) {
        if (!word) return;
        if (sh < 0) return; // below the quantum; exact quantisation drops it
        size_t li = static_cast<size_t>(sh >> 6);
        int b = sh & 63;
        size_t need = li + 2;
        if (d.size() < need) d.resize(need, 0);
        u128 cur = static_cast<u128>(word) << b;
        u128 s = static_cast<u128>(d[li]) + static_cast<std::uint64_t>(cur);
        d[li] = static_cast<std::uint64_t>(s);
        std::uint64_t carry = static_cast<std::uint64_t>((s >> 64) + (cur >> 64));
        size_t idx = li + 1;
        while (carry) {
            if (idx >= d.size()) d.resize(idx + 1, 0);
            u128 s2 = static_cast<u128>(d[idx]) + carry;
            d[idx] = static_cast<std::uint64_t>(s2);
            carry = static_cast<std::uint64_t>(s2 >> 64);
            ++idx;
        }
        trim();
    }

    // Rounded (nearest-even) conversion to double.  Values whose magnitude
    // exceeds the double range return +/-inf via ldexp, which is acceptable
    // for diagnostics; the regression path uses ratio_to_double instead.
    double to_double() const {
        if (d.empty()) return 0.0;
        int bl = bitlen();
        int shift = bl - 53;
        if (shift <= 0) return static_cast<double>(extract(0, bl));
        std::uint64_t hi53 = extract(shift, 53);
        bool round_up = false;
        if (extract(shift - 1, 1)) {
            bool sticky = (shift - 1 > 0) ? (extract(0, shift - 1) != 0) : false;
            round_up = sticky || ((hi53 & 1u) != 0);
        }
        if (round_up) hi53 += 1; // may overflow 53 bits; ldexp handles the carry
        return std::ldexp(static_cast<double>(hi53), shift);
    }
};

// Signed big integer: sign + magnitude.
struct BigS {
    BigU mag;
    int sign = 0; // -1, 0, +1

    BigS() {}
    static BigS from_i64(long long v) {
        BigS r;
        if (v == 0) return r;
        r.sign = v < 0 ? -1 : 1;
        r.mag = BigU(static_cast<std::uint64_t>(v < 0 ? -v : v));
        return r;
    }
    static BigS from_u64_mag(std::uint64_t v, int s) {
        BigS r;
        if (v == 0 || s == 0) return r;
        r.mag = BigU(v);
        r.sign = s < 0 ? -1 : 1;
        return r;
    }
    bool is_zero() const { return sign == 0 || mag.is_zero(); }
    int signum() const { return is_zero() ? 0 : sign; }

    static BigS add(const BigS& a, const BigS& b) {
        if (a.is_zero()) return b;
        if (b.is_zero()) return a;
        BigS r;
        if (a.sign == b.sign) {
            r.mag = a.mag; r.mag.add_to(b.mag); r.sign = a.sign;
            return r;
        }
        int c = BigU::cmp(a.mag, b.mag);
        if (c == 0) return BigS();
        if (c > 0) { r.mag = a.mag; r.mag.sub_to(b.mag); r.sign = a.sign; }
        else { r.mag = b.mag; r.mag.sub_to(a.mag); r.sign = b.sign; }
        return r;
    }
    static BigS sub(const BigS& a, const BigS& b) {
        BigS nb = b; if (!nb.is_zero()) nb.sign = -nb.sign;
        return add(a, nb);
    }
    static BigS mul(const BigS& a, const BigS& b) {
        BigS r;
        if (a.is_zero() || b.is_zero()) return r;
        BigU::mul(a.mag, b.mag, r.mag);
        r.sign = a.sign * b.sign;
        if (r.mag.is_zero()) r.sign = 0;
        return r;
    }
    static int cmp(const BigS& a, const BigS& b) {
        if (a.sign != b.sign) return a.sign < b.sign ? -1 : 1;
        if (a.sign == 0) return 0;
        int c = BigU::cmp(a.mag, b.mag);
        return a.sign > 0 ? c : -c;
    }
};

// Long division core: compute q = floor(A / B) and remainder, where the caller
// has arranged that 2^62 <= A/B < 2^64 (so q fits a uint64 exactly).  Returns
// q and leaves the remainder in `rem` for rounding decisions.
inline std::uint64_t div_quotient(const BigU& A, const BigU& B, BigU& rem) {
    std::uint64_t q = 0;
    rem = A;
    int top = rem.bitlen() - B.bitlen(); // >= 0 by precondition
    for (int j = top; j >= 0; --j) {
        q <<= 1;
        if (BigU::cmp_shifted(rem, B, j) >= 0) { rem.sub_shifted(B, j); q |= 1; }
    }
    return q;
}

// Rounded num/den -> double (nearest).  den must be non-zero.  Ratios whose
// exponent is far outside the double range return +/-inf, never NaN.
inline double ratio_to_double(const BigS& num, const BigS& den) {
    if (num.is_zero()) return 0.0;
    if (den.is_zero()) return num.sign > 0 ? INFINITY : -INFINITY;
    const BigU& n = num.mag;
    const BigU& d = den.mag;
    int e = n.bitlen() - d.bitlen();   // ratio in [2^(e-1), 2^(e+1))
    if (e > 1100 || e < -1100) return num.sign > 0 ? INFINITY : -INFINITY;
    // Scale so the quotient lands in [2^62, 2^64).
    int S = 63 - e;
    BigU nn = S >= 0 ? n.shifted(S) : n;
    BigU dd = S >= 0 ? d : d.shifted(-S);
    BigU rem;
    std::uint64_t q = div_quotient(nn, dd, rem);
    // Round to nearest using the exact remainder: if 2*rem >= dd, increment.
    if (BigU::cmp_shifted(dd, rem, 1) <= 0) ++q; // q < 2^63 so cannot wrap here
    double v = std::ldexp(static_cast<double>(q), -S);
    return num.sign < 0 ? -v : v;
}

// num/den -> mantissa in [1,2) and binary exponent `exp2`, for ratios too
// large/small for a plain double.  value = mant * 2^exp2.
inline double ratio_to_scaled(const BigS& num, const BigS& den, int* exp2) {
    *exp2 = 0;
    if (num.is_zero()) return 0.0;
    if (den.is_zero()) { *exp2 = 100000; return num.sign > 0 ? 1.0 : -1.0; }
    const BigU& n = num.mag;
    const BigU& d = den.mag;
    int e = n.bitlen() - d.bitlen();
    int S = 63 - e;
    BigU nn = S >= 0 ? n.shifted(S) : n;
    BigU dd = S >= 0 ? d : d.shifted(-S);
    BigU rem;
    std::uint64_t q = div_quotient(nn, dd, rem);
    if (BigU::cmp_shifted(dd, rem, 1) <= 0) ++q;
    // ratio ~= q * 2^-S with q ~ 2^63, so ratio ~= (q/2^63) * 2^(63-S)
    double mant = std::ldexp(static_cast<double>(q), -63);
    int ex = 63 - S;
    while (mant >= 2.0) { mant *= 0.5; ++ex; }
    while (mant < 1.0 && mant > 0.0) { mant *= 2.0; --ex; }
    *exp2 = ex;
    return num.sign < 0 ? -mant : mant;
}

// Ratio of two scaled exact integers:
//     value = (num * 2^-qn) / (den * 2^-qd)
// with saturating exponents, so fixed-point moments at known scales can be
// combined without ever overflowing a double in an intermediate value.
inline double ratio_scaled(const BigS& num, int qn, const BigS& den, int qd,
                           bool* overflow = nullptr) {
    if (overflow) *overflow = false;
    if (num.is_zero()) return 0.0;
    int e2 = 0;
    double m = ratio_to_scaled(num, den, &e2);
    int e = e2 + qd - qn;
    if (e > 1023) { if (overflow) *overflow = true; return m > 0 ? INFINITY : -INFINITY; }
    if (e < -1074) { if (overflow) *overflow = true; return m > 0 ? 0.0 : -0.0; }
    return std::ldexp(m, e);
}

} // namespace et
