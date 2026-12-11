// Small deterministic 3D geometry / linear-algebra helpers (double only).
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace pcal {

constexpr double PI = 3.14159265358979323846;
constexpr double DEG2RAD = PI / 180.0;
constexpr double RAD2DEG = 180.0 / PI;

inline bool nearlyEqual(double a, double b, double tol = 1e-12) {
    return std::fabs(a - b) <= tol * std::max(1.0, std::fabs(a) + std::fabs(b));
}

struct Vec3 {
    double x = 0, y = 0, z = 0;

    Vec3() = default;
    Vec3(double X, double Y, double Z) : x(X), y(Y), z(Z) {}

    double& operator[](int i) { return i == 0 ? x : (i == 1 ? y : z); }
    double operator[](int i) const { return i == 0 ? x : (i == 1 ? y : z); }

    Vec3& operator+=(const Vec3& o) { x += o.x; y += o.y; z += o.z; return *this; }
    Vec3& operator-=(const Vec3& o) { x -= o.x; y -= o.y; z -= o.z; return *this; }
    Vec3& operator*=(double s) { x *= s; y *= s; z *= s; return *this; }
};

inline Vec3 operator+(Vec3 a, const Vec3& b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
inline Vec3 operator-(Vec3 a, const Vec3& b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
inline Vec3 operator-(const Vec3& a) { return {-a.x, -a.y, -a.z}; }
inline Vec3 operator*(Vec3 a, double s) { return {a.x * s, a.y * s, a.z * s}; }
inline Vec3 operator*(double s, Vec3 a) { return a * s; }
inline Vec3 operator/(Vec3 a, double s) { return a * (1.0 / s); }

inline double dot(const Vec3& a, const Vec3& b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline Vec3 cross(const Vec3& a, const Vec3& b) {
    return {a.y * b.z - a.z * b.y,
            a.z * b.x - a.x * b.z,
            a.x * b.y - a.y * b.x};
}
inline double norm2(const Vec3& a) { return dot(a, a); }
inline double norm(const Vec3& a) { return std::sqrt(norm2(a)); }
inline Vec3 normalized(const Vec3& a) {
    double n = norm(a);
    if (n < 1e-300) return {0, 0, 0};
    return a / n;
}
inline double dist(const Vec3& a, const Vec3& b) { return norm(a - b); }

// Row-major 3x3 matrix.
struct Mat3 {
    double m[3][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};

    static Mat3 identity() { return Mat3{}; }
    static Mat3 zero() { Mat3 r; for (auto& row : r.m) for (double& v : row) v = 0; return r; }

    double* operator[](int i) { return m[i]; }
    const double* operator[](int i) const { return m[i]; }

    Vec3 apply(const Vec3& v) const {
        return {m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
                m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
                m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z};
    }
    Vec3 operator*(const Vec3& v) const { return apply(v); }

    Mat3 operator*(const Mat3& b) const {
        Mat3 r = Mat3::zero();
        for (int i = 0; i < 3; ++i)
            for (int k = 0; k < 3; ++k)
                for (int j = 0; j < 3; ++j)
                    r.m[i][j] += m[i][k] * b.m[k][j];
        return r;
    }
    Mat3 transposed() const {
        Mat3 r = Mat3::zero();
        for (int i = 0; i < 3; ++i)
            for (int j = 0; j < 3; ++j) r.m[j][i] = m[i][j];
        return r;
    }
    double determinant() const {
        return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
             - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
             + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    }
    Mat3 inverse() const {
        double det = determinant();
        if (std::fabs(det) < 1e-300) return Mat3::identity();
        double inv = 1.0 / det;
        Mat3 r;
        r.m[0][0] = (m[1][1] * m[2][2] - m[1][2] * m[2][1]) * inv;
        r.m[0][1] = (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * inv;
        r.m[0][2] = (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * inv;
        r.m[1][0] = (m[1][2] * m[2][0] - m[1][0] * m[2][2]) * inv;
        r.m[1][1] = (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * inv;
        r.m[1][2] = (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * inv;
        r.m[2][0] = (m[1][0] * m[2][1] - m[1][1] * m[2][0]) * inv;
        r.m[2][1] = (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * inv;
        r.m[2][2] = (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * inv;
        return r;
    }

    std::array<double, 9> rowMajor() const {
        return {m[0][0], m[0][1], m[0][2], m[1][0], m[1][1], m[1][2], m[2][0], m[2][1], m[2][2]};
    }
};

// Skew-symmetric matrix [w]_x such that [w]_x v = w x v.
inline Mat3 skew(const Vec3& w) {
    Mat3 r = Mat3::zero();
    r.m[0][1] = -w.z; r.m[0][2] = w.y;
    r.m[1][0] = w.z;  r.m[1][2] = -w.x;
    r.m[2][0] = -w.y; r.m[2][1] = w.x;
    return r;
}

// Rotation matrix from a rotation vector (axis * angle in radians), Rodrigues.
inline Mat3 rotationVectorToMatrix(const Vec3& w) {
    double theta = norm(w);
    if (theta < 1e-14) {
        // First-order: I + [w]_x (good enough for GN steps and tiny corrections).
        Mat3 r = Mat3::identity();
        Mat3 s = skew(w);
        for (int i = 0; i < 3; ++i)
            for (int j = 0; j < 3; ++j) r.m[i][j] += s.m[i][j];
        return r;
    }
    Vec3 a = w / theta;
    double c = std::cos(theta), s = std::sin(theta);
    Mat3 r = Mat3::identity();
    // R = c I + (1-c) a a^T + s [a]_x
    for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j)
            r.m[i][j] = (i == j ? c : 0.0) + (1.0 - c) * a[i] * a[j];
    Mat3 sk = skew(a);
    for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) r.m[i][j] += s * sk.m[i][j];
    return r;
}

// Rotation vector (radians) corresponding to R, in the left-perturbation
// convention R = exp([w]_x) (w expressed in the target/world frame).
inline Vec3 matrixToRotationVector(const Mat3& R) {
    double tr = R.m[0][0] + R.m[1][1] + R.m[2][2];
    double cosTheta = std::max(-1.0, std::min(1.0, (tr - 1.0) * 0.5));
    double theta = std::acos(cosTheta);
    if (theta < 1e-12) {
        return {0.5 * (R.m[2][1] - R.m[1][2]),
                0.5 * (R.m[0][2] - R.m[2][0]),
                0.5 * (R.m[1][0] - R.m[0][1])};
    }
    if (theta > PI - 1e-6) {
        // Near pi: recover axis from the symmetric part.
        Vec3 axis;
        double d0 = R.m[0][0] + 1.0, d1 = R.m[1][1] + 1.0, d2 = R.m[2][2] + 1.0;
        if (d0 >= d1 && d0 >= d2) axis = {d0, R.m[0][1] + R.m[1][0], R.m[0][2] + R.m[2][0]};
        else if (d1 >= d2) axis = {R.m[1][0] + R.m[0][1], d1, R.m[1][2] + R.m[2][1]};
        else axis = {R.m[2][0] + R.m[0][2], R.m[2][1] + R.m[1][2], d2};
        axis = normalized(axis);
        return axis * theta;
    }
    double sinTheta = std::sin(theta);
    Vec3 axis = {(R.m[2][1] - R.m[1][2]) / (2.0 * sinTheta),
                 (R.m[0][2] - R.m[2][0]) / (2.0 * sinTheta),
                 (R.m[1][0] - R.m[0][1]) / (2.0 * sinTheta)};
    return axis * theta;
}

// Geodesic angle (radians) between two rotations: angle of R_a * R_b^T.
inline double rotationAngleBetween(const Mat3& Ra, const Mat3& Rb) {
    Mat3 d = Ra * Rb.transposed();
    double tr = d.m[0][0] + d.m[1][1] + d.m[2][2];
    return std::acos(std::max(-1.0, std::min(1.0, (tr - 1.0) * 0.5)));
}

// Intrinsic X->Y->Z Euler angles in degrees, R = Rx(a) Ry(b) Rz(c).
inline Vec3 matrixToEulerXYZDeg(const Mat3& R) {
    double b = std::asin(std::max(-1.0, std::min(1.0, R.m[0][2])));
    double a = std::atan2(-R.m[1][2], R.m[2][2]);
    double c = std::atan2(-R.m[0][1], R.m[0][0]);
    return {a * RAD2DEG, b * RAD2DEG, c * RAD2DEG};
}

// Quaternion (x,y,z,w) from a rotation matrix (Shepperd).
inline std::array<double, 4> matrixToQuatXYZW(const Mat3& R) {
    double tr = R.m[0][0] + R.m[1][1] + R.m[2][2];
    double q[4];  // x,y,z,w
    if (tr > 0) {
        double S = std::sqrt(tr + 1.0) * 2.0;
        q[3] = 0.25 * S;
        q[0] = (R.m[2][1] - R.m[1][2]) / S;
        q[1] = (R.m[0][2] - R.m[2][0]) / S;
        q[2] = (R.m[1][0] - R.m[0][1]) / S;
    } else if (R.m[0][0] > R.m[1][1] && R.m[0][0] > R.m[2][2]) {
        double S = std::sqrt(1.0 + R.m[0][0] - R.m[1][1] - R.m[2][2]) * 2.0;
        q[3] = (R.m[2][1] - R.m[1][2]) / S;
        q[0] = 0.25 * S;
        q[1] = (R.m[0][1] + R.m[1][0]) / S;
        q[2] = (R.m[0][2] + R.m[2][0]) / S;
    } else if (R.m[1][1] > R.m[2][2]) {
        double S = std::sqrt(1.0 + R.m[1][1] - R.m[0][0] - R.m[2][2]) * 2.0;
        q[3] = (R.m[0][2] - R.m[2][0]) / S;
        q[0] = (R.m[0][1] + R.m[1][0]) / S;
        q[1] = 0.25 * S;
        q[2] = (R.m[1][2] + R.m[2][1]) / S;
    } else {
        double S = std::sqrt(1.0 + R.m[2][2] - R.m[0][0] - R.m[1][1]) * 2.0;
        q[3] = (R.m[1][0] - R.m[0][1]) / S;
        q[0] = (R.m[0][2] + R.m[2][0]) / S;
        q[1] = (R.m[1][2] + R.m[2][1]) / S;
        q[2] = 0.25 * S;
    }
    double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return {q[0] / n, q[1] / n, q[2] / n, q[3] / n};
}

inline Mat3 quatXYZWToMatrix(const std::array<double, 4>& qin) {
    double x = qin[0], y = qin[1], z = qin[2], w = qin[3];
    double n = std::sqrt(x * x + y * y + z * z + w * w);
    if (n < 1e-300) return Mat3::identity();
    x /= n; y /= n; z /= n; w /= n;
    Mat3 R;
    R.m[0][0] = 1 - 2 * (y * y + z * z);
    R.m[0][1] = 2 * (x * y - z * w);
    R.m[0][2] = 2 * (x * z + y * w);
    R.m[1][0] = 2 * (x * y + z * w);
    R.m[1][1] = 1 - 2 * (x * x + z * z);
    R.m[1][2] = 2 * (y * z - x * w);
    R.m[2][0] = 2 * (x * z - y * w);
    R.m[2][1] = 2 * (y * z + x * w);
    R.m[2][2] = 1 - 2 * (x * x + y * y);
    return R;
}

inline Mat3 eulerXYZDegToMatrix(const Vec3& deg) {
    double a = deg.x * DEG2RAD, b = deg.y * DEG2RAD, c = deg.z * DEG2RAD;
    Mat3 Rx, Ry, Rz;
    Rx.m[1][1] = std::cos(a); Rx.m[1][2] = -std::sin(a);
    Rx.m[2][1] = std::sin(a); Rx.m[2][2] = std::cos(a);
    Ry.m[0][0] = std::cos(b); Ry.m[0][2] = std::sin(b);
    Ry.m[2][0] = -std::sin(b); Ry.m[2][2] = std::cos(b);
    Rz.m[0][0] = std::cos(c); Rz.m[0][1] = -std::sin(c);
    Rz.m[1][0] = std::sin(c); Rz.m[1][1] = std::cos(c);
    return Rx * Ry * Rz;
}

// Robust median of a vector (copies/sorts internally).
inline double medianOf(std::vector<double> v) {
    if (v.empty()) return 0.0;
    std::sort(v.begin(), v.end());
    size_t n = v.size();
    if (n % 2) return v[n / 2];
    return 0.5 * (v[n / 2 - 1] + v[n / 2]);
}

// Symmetric cyclic Jacobi eigendecomposition for a small fixed-size matrix.
// Returns eigenvalues sorted descending; V columns are the matching eigenvectors.
template <int N>
inline void jacobiEigen(double A[N][N], double eigval[N], double V[N][N]) {
    for (int i = 0; i < N; ++i)
        for (int j = 0; j < N; ++j) V[i][j] = (i == j ? 1.0 : 0.0);

    for (int sweep = 0; sweep < 200; ++sweep) {
        double off = 0.0;
        for (int p = 0; p < N; ++p)
            for (int q = p + 1; q < N; ++q) off += A[p][q] * A[p][q];
        double scale = 0.0;
        for (int i = 0; i < N; ++i) scale += A[i][i] * A[i][i];
        if (off <= 1e-30 * std::max(1.0, scale)) break;

        for (int p = 0; p < N; ++p) {
            for (int q = p + 1; q < N; ++q) {
                if (std::fabs(A[p][q]) < 1e-18) continue;
                double app = A[p][p], aqq = A[q][q], apq = A[p][q];
                double tau = (aqq - app) / (2.0 * apq);
                double t;
                if (tau >= 0) t = 1.0 / (tau + std::sqrt(1.0 + tau * tau));
                else t = -1.0 / (-tau + std::sqrt(1.0 + tau * tau));
                double c = 1.0 / std::sqrt(1.0 + t * t);
                double s = t * c;
                // Rotate rows/cols p,q of A.
                for (int k = 0; k < N; ++k) {
                    double akp = A[k][p], akq = A[k][q];
                    A[k][p] = c * akp - s * akq;
                    A[k][q] = s * akp + c * akq;
                }
                for (int k = 0; k < N; ++k) {
                    double apk = A[p][k], aqk = A[q][k];
                    A[p][k] = c * apk - s * aqk;
                    A[q][k] = s * apk + c * aqk;
                }
                // Accumulate eigenvectors V <- V J.
                for (int k = 0; k < N; ++k) {
                    double vkp = V[k][p], vkq = V[k][q];
                    V[k][p] = c * vkp - s * vkq;
                    V[k][q] = s * vkp + c * vkq;
                }
            }
        }
    }
    for (int i = 0; i < N; ++i) eigval[i] = A[i][i];
    // Sort descending (selection sort, N <= 6).
    for (int i = 0; i < N; ++i) {
        int best = i;
        for (int j = i + 1; j < N; ++j)
            if (eigval[j] > eigval[best]) best = j;
        if (best != i) {
            std::swap(eigval[i], eigval[best]);
            for (int k = 0; k < N; ++k) std::swap(V[k][i], V[k][best]);
        }
    }
}

// Student-t 0.975 quantile via inverse regularized incomplete beta + bisection.
namespace detail {
inline double betacf(double a, double b, double x) {
    const int MAXIT = 200;
    const double EPS = 3e-14;
    double qab = a + b, qap = a + 1.0, qam = a - 1.0;
    double c = 1.0;
    double d = 1.0 / (1.0 - qab * x / qap);
    if (!std::isfinite(d)) d = 1e300;
    d = std::max(-1e300, std::min(1e300, d));
    double h = d;
    for (int m = 1; m <= MAXIT; ++m) {
        double m2 = 2.0 * m;
        double aa = m * (b - m) * x / ((qam + m2) * (a + m2));
        d = 1.0 + aa * d;
        if (!std::isfinite(d)) d = 1e300;
        d = std::max(-1e300, std::min(1e300, d));
        c = 1.0 + aa / c;
        if (!std::isfinite(c)) c = 1e300;
        c = std::max(-1e300, std::min(1e300, c));
        d = 1.0 / d;
        h *= d * c;
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
        d = 1.0 + aa * d;
        if (!std::isfinite(d)) d = 1e300;
        d = std::max(-1e300, std::min(1e300, d));
        c = 1.0 + aa / c;
        if (!std::isfinite(c)) c = 1e300;
        c = std::max(-1e300, std::min(1e300, c));
        d = 1.0 / d;
        double del = d * c;
        h *= del;
        if (std::fabs(del - 1.0) < EPS) break;
    }
    return h;
}

inline double betai(double a, double b, double x) {
    if (x <= 0.0) return 0.0;
    if (x >= 1.0) return 1.0;
    double lbeta = std::lgamma(a + b) - std::lgamma(a) - std::lgamma(b);
    double bt = std::exp(lbeta + a * std::log(x) + b * std::log(1.0 - x));
    if (x < (a + 1.0) / (a + b + 2.0))
        return bt * betacf(a, b, x) / a;
    return 1.0 - bt * betacf(b, a, 1.0 - x) / b;
}

// Two-sided Student-t CDF for t >= 0: P(T <= t).
inline double studentTCdfPositive(double t, double df) {
    if (t <= 0.0) return 0.5;
    double x = df / (df + t * t);
    double ib = betai(df / 2.0, 0.5, x);  // I_{df/(df+t^2)}(df/2, 1/2)
    return 1.0 - 0.5 * ib;
}
}  // namespace detail

// Quantile of the Student-t distribution at probability p (e.g. 0.975).
inline double studentTQuantile(double p, double df) {
    if (df <= 0) return 1.959963984540054;  // normal fallback
    if (p <= 0.5) return -studentTQuantile(1.0 - p, df);
    double lo = 0.0, hi = 1000.0;
    for (int i = 0; i < 80; ++i) {
        double mid = 0.5 * (lo + hi);
        if (detail::studentTCdfPositive(mid, df) < p) lo = mid;
        else hi = mid;
    }
    return 0.5 * (lo + hi);
}

// Deterministic xorshift64* RNG (for built-in self tests / generators).
struct Rng {
    uint64_t state = 0x123456789abcdef0ULL;
    explicit Rng(uint64_t seed = 0x9e3779b97f4a7c15ULL) : state(seed | 1ULL) {}
    uint64_t nextU64() {
        uint64_t x = state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        state = x;
        return x * 0x2545F4914F6CDD1DULL;
    }
    double uniform01() { return (nextU64() >> 11) * (1.0 / 9007199254740992.0); }
    double uniform(double a, double b) { return a + (b - a) * uniform01(); }
    double gaussian() {  // Box-Muller
        double u1 = std::max(1e-300, uniform01());
        double u2 = uniform01();
        return std::sqrt(-2.0 * std::log(u1)) * std::cos(2.0 * PI * u2);
    }
};

}  // namespace pcal
