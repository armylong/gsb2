// et/exact.hpp — exact fixed-point accumulation of weighted moments.
//
// A double is a dyadic rational m * 2^e with a 53-bit integer mantissa.  Every
// quantity the regression needs is a polynomial in the row doubles (w, y) and
// the integer timestamp t:
//
//   A  = sum w          B  = sum w*t        C  = sum w*t^2
//   D  = sum w*y        E  = sum w*t*y      F  = sum w*y^2     G = sum w^2
//   A0 = sum 1          B0 = sum t          C0 = sum t^2
//   D0 = sum y          E0 = sum t*y        F0 = sum y^2
//
// plus, per auxiliary column c:  sum c, sum c*t, sum c*t^2, sum c^2.
//
// All are accumulated as exact integers in units of Q = 2^-Q_SHIFT.  Each
// product decomposes into a few 64-bit words with no rounding:
//   * mantissa * mantissa <= 106 bits  -> one u128
//   * mantissa * uint64 t <= 117 bits  -> one u128
//   * (mantissa*mantissa) * t          -> two u128 partial products
// The accumulator split by sign (`pos`, `neg`) makes every step a pure integer
// add; hence associative, commutative, exact.  `neg = true` performs the exact
// inverse, which is what makes rolling-window removal exact.
#pragma once

#include "et/bigint.hpp"

#include <cmath>
#include <cstdint>
#include <cstring>

namespace et {

// Quantum exponent: smallest possible product exponent is about -3222
// (w*y^2 with subnormals), largest about +3072.  4300 keeps all exact.
constexpr int Q_SHIFT = 4300;

// NOTE: every helper adds exactly *one* Q_SHIFT to the stored integer (see
// Acc::add_word), and its `sh` argument already includes all mantissa
// exponents.  Therefore **every moment is stored uniformly as value * 2^Q**,
// regardless of how many double factors it contains.  Products of k moments
// consequently sit at scale 2^(kQ).
// A moment stored at value*2^Q means a product of k moments is at 2^(kQ):
//   A*C (Delta) at 2^(2Q), F*Delta at 2^(3Q), D*D*C at 2^(3Q); etc.

// Every Acc stores its value multiplied by 2^Q_SHIFT as an exact integer.
// A product of k such integers therefore equals (product of the k values)
// * 2^(k*Q_SHIFT): the regression formulas only ever need this rule, and all
// divisions are done by ratio_scaled() with the correct powers of two, so no
// fixed-point scale ever has to be guessed.

// Signed fixed-point accumulator: value = (pos - neg) * 2^-Q_SHIFT.
struct Acc {
    BigU pos, neg;

    void add_word(std::uint64_t w, int sh, bool negative) {
        if (!w) return;
        (negative ? neg : pos).add_word_shifted(w, sh + Q_SHIFT);
    }
    bool is_zero() const { return pos.is_zero() && neg.is_zero(); }

    BigS value() const {
        BigS a; a.mag = pos; a.sign = pos.is_zero() ? 0 : 1;
        BigS b; b.mag = neg; b.sign = neg.is_zero() ? 0 : -1;
        return BigS::add(a, b);
    }
    // (pos - neg) / 2^Q_SHIFT rounded to double.
    double to_double() const {
        BigS num = value();
        if (num.is_zero()) return 0.0;
        return ratio_to_double(num, unit());
    }
    bool exactly_zero() const { return pos.is_zero() && neg.is_zero(); }
    static const BigS& unit() {
        static BigS u = [] { BigS t; t.mag = BigU(1).shifted(Q_SHIFT); t.sign = 1; return t; }();
        return u;
    }
};

struct MantExp {
    std::uint64_t m = 0;
    int e = 0;
    int sign = 0; // -1, 0, +1
};

inline MantExp split_double(double v) {
    MantExp s;
    if (v == 0.0 || !std::isfinite(v)) return s;
    s.sign = v < 0 ? -1 : 1;
    std::uint64_t bits;
    std::memcpy(&bits, &v, 8);
    const std::uint64_t bexp = (bits >> 52) & 0x7FF;
    std::uint64_t mant = bits & ((std::uint64_t(1) << 52) - 1);
    if (bexp == 0) { // subnormal: shift to 53 bits exactly
        if (!mant) { s.sign = 0; return s; }
        int bl = bitlen64(mant);
        mant <<= (53 - bl);
        s.m = mant;
        s.e = -1074 - (53 - bl);
    } else {
        s.m = mant | (std::uint64_t(1) << 52);
        s.e = static_cast<int>(bexp) - 1075;
    }
    return s;
}

inline void acc_add_u128(Acc& acc, u128 v, int sh, bool negative) {
    if (!v) return;
    acc.add_word(static_cast<std::uint64_t>(v), sh, negative);
    std::uint64_t hi = static_cast<std::uint64_t>(v >> 64);
    if (hi) acc.add_word(hi, sh + 64, negative);
}

// add sign * (p * q * 2^sh), p <= u128, q <= u64
inline void acc_add_u128_mul_u64(Acc& acc, u128 p, std::uint64_t q, int sh, bool negative) {
    if (!p || !q) return;
    acc_add_u128(acc, static_cast<u128>(static_cast<std::uint64_t>(p)) * q, sh, negative);
    std::uint64_t p1 = static_cast<std::uint64_t>(p >> 64);
    if (p1) acc_add_u128(acc, static_cast<u128>(p1) * q, sh + 64, negative);
}

// --- moment helpers (negative == true removes the contribution) -----------

inline void acc_add_w(Acc& acc, double w, bool negative) {
    MantExp a = split_double(w);
    if (!a.sign) return;
    // account for the value's OWN sign as well as the removal flag
    acc.add_word(a.m, a.e, negative != (a.sign < 0));
}

inline void acc_add_double(Acc& acc, double v, bool negative) {
    acc_add_w(acc, v, negative); // one-double sum, same form
}

inline void acc_add_two_double(Acc& acc, double a, double b, bool negative) {
    MantExp x = split_double(a), y = split_double(b);
    if (!x.sign || !y.sign) return;
    acc_add_u128(acc, static_cast<u128>(x.m) * y.m, x.e + y.e,
                 negative != ((x.sign * y.sign) < 0));
}

inline void acc_add_double_t(Acc& acc, double v, std::uint64_t t, bool negative) {
    MantExp s = split_double(v);
    if (!s.sign) return;
    acc_add_u128(acc, static_cast<u128>(s.m) * t, s.e, negative != (s.sign < 0));
}

inline void acc_add_double_t2(Acc& acc, double v, std::uint64_t t, bool negative) {
    MantExp s = split_double(v);
    if (!s.sign) return;
    u128 t2 = static_cast<u128>(t) * t;
    acc_add_u128_mul_u64(acc, t2, s.m, s.e, negative != (s.sign < 0));
}

inline void acc_add_wyt(Acc& acc, double w, double y, std::uint64_t t, bool negative) {
    MantExp a = split_double(w), b = split_double(y);
    if (!a.sign || !b.sign) return;
    u128 p = static_cast<u128>(a.m) * b.m;
    acc_add_u128_mul_u64(acc, p, t, a.e + b.e, negative != ((a.sign * b.sign) < 0));
}

inline void acc_add_wy2(Acc& acc, double w, double y, bool negative) {
    MantExp a = split_double(w), b = split_double(y);
    if (!a.sign || !b.sign) return;
    u128 p = static_cast<u128>(a.m) * b.m;      // mantissa(w)*mantissa(y)
    // value = (a.m*2^a.e)*(b.m*2^b.e)^2 -> exponent a.e + 2*b.e
    // y appears SQUARED, so its sign must not leak into the product sign;
    // only the weight's sign matters.
    acc_add_u128_mul_u64(acc, p, b.m, a.e + 2 * b.e, negative != (a.sign < 0));
}

inline void acc_add_wt2(Acc& acc, double w, std::uint64_t t, bool negative) {
    MantExp a = split_double(w);
    if (!a.sign) return;
    u128 t2 = static_cast<u128>(t) * t;
    acc_add_u128_mul_u64(acc, t2, a.m, a.e, negative != (a.sign < 0));
}

inline void acc_add_w2(Acc& acc, double w, bool negative) {
    MantExp a = split_double(w);
    if (!a.sign) return;
    acc_add_u128(acc, static_cast<u128>(a.m) * a.m, 2 * a.e, negative);
}

// backward-compatible add-only shorthands
inline void acc_add_w(Acc& a, double w) { acc_add_w(a, w, false); }
inline void acc_add_two_double(Acc& a, double x, double y) { acc_add_two_double(a, x, y, false); }
inline void acc_add_double_t(Acc& a, double v, std::uint64_t t) { acc_add_double_t(a, v, t, false); }
inline void acc_add_double_t2(Acc& a, double v, std::uint64_t t) { acc_add_double_t2(a, v, t, false); }
inline void acc_add_wyt(Acc& a, double w, double y, std::uint64_t t) { acc_add_wyt(a, w, y, t, false); }
inline void acc_add_wy2(Acc& a, double w, double y) { acc_add_wy2(a, w, y, false); }
inline void acc_add_wt2(Acc& a, double w, std::uint64_t t) { acc_add_wt2(a, w, t, false); }
inline void acc_add_w2(Acc& a, double w) { acc_add_w2(a, w, false); }

} // namespace et
