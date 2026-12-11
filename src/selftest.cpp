#include "selftest.hpp"

#include "engine.hpp"
#include "report.hpp"

#include <cmath>
#include <cstdio>
#include <iostream>
#include <map>
#include <string>
#include <vector>

namespace pcal {
namespace {

int g_failures = 0;
int g_checks = 0;

void check(bool cond, const std::string& msg) {
    ++g_checks;
    if (!cond) {
        ++g_failures;
        std::cerr << "  [FAIL] " << msg << "\n";
    }
}

void section(const std::string& name) {
    std::cout << "\n== " << name << " ==\n";
}

std::string fnum(double v, int prec = 6) {
    if (!std::isfinite(v)) return "NA";
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", prec, v);
    return buf;
}

Vec3 randomVecBall(Rng& r, double bound) {
    while (true) {
        Vec3 v{r.uniform(-1, 1), r.uniform(-1, 1), r.uniform(-1, 1)};
        if (norm2(v) <= 1.0 && norm2(v) > 1e-12) return v * bound;
    }
}

Mat3 randomRotation(Rng& r) {
    std::array<double, 4> q = {r.gaussian(), r.gaussian(), r.gaussian(), r.gaussian()};
    double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (double& v : q) v /= n;
    return quatXYZWToMatrix(q);
}

void tangentBasis(const Vec3& n, Vec3& a, Vec3& b) {
    Vec3 ref = std::fabs(n.z) < 0.9 ? Vec3{0, 0, 1} : Vec3{1, 0, 0};
    a = normalized(cross(n, ref));
    b = cross(n, a);
}

struct GenOpts {
    int perPlane = 260;
    double side = 160.0;          // in-plane sampling side length (mm)
    double noiseSigma = 0.02;     // gaussian normal noise sigma (mm)
    bool boundedNoise = false;     // uniform +-0.05 instead of gaussian
    double outlierFrac = 0.18;
    double outlierMin = 1.5;
    double outlierMax = 80.0;
    bool clusterEdge = true;
    double initPosBound = 10.0;   // mm
    double initAngBoundDeg = 3.0; // degrees
    double initNearBoundary = 0.0; // if >0, perturb magnitude in [f,1]*bound
    bool initOnBoundary = false;   // use exactly the bound magnitude, random direction
    bool randomTruthPose = true;
    double truthPosBound = 250.0;
};

SyntheticCase makeCase(Rng& r, const std::vector<PlaneSpec>& planes, const GenOpts& o) {
    SyntheticCase c;
    c.planes = planes;

    Mat3 Rt = o.randomTruthPose ? randomRotation(r) : Mat3::identity();
    Vec3 tt = o.randomTruthPose ? Vec3{r.uniform(-o.truthPosBound, o.truthPosBound),
                                      r.uniform(-o.truthPosBound, o.truthPosBound),
                                      r.uniform(-o.truthPosBound, o.truthPosBound)}
                                : Vec3{0, 0, 0};
    c.truth.rotation = Rt;
    c.truth.position = tt;

    double pf = o.initNearBoundary;
    Vec3 et;
    double angDeg;
    Vec3 axis = normalized(randomVecBall(r, 1.0));
    if (o.initOnBoundary) {
        et = normalized(randomVecBall(r, 1.0)) * o.initPosBound;
        angDeg = o.initAngBoundDeg;
    } else {
        et = randomVecBall(r, o.initPosBound) * (pf > 0 ? r.uniform(pf, 1.0) : 1.0);
        angDeg = o.initAngBoundDeg * (pf > 0 ? r.uniform(pf, 1.0) : r.uniform(0, 1));
    }
    Mat3 R0 = rotationVectorToMatrix(axis * (angDeg * DEG2RAD)) * Rt;
    c.initial.rotation = R0;
    c.initial.position = tt + et;

    for (const PlaneSpec& ps : planes) {
        Vec3 a, b;
        tangentBasis(ps.normal, a, b);
        std::vector<Vec3> pts;
        std::vector<unsigned char> inl;
        pts.reserve(o.perPlane);
        inl.reserve(o.perPlane);
        for (int k = 0; k < o.perPlane; ++k) {
            bool out = r.uniform01() < o.outlierFrac;
            double u = r.uniform(-o.side / 2, o.side / 2);
            double v = r.uniform(-o.side / 2, o.side / 2);
            if (out && o.clusterEdge) {
                // Reflected bright-edge cluster: hug one edge of the face.
                u = o.side / 2 + r.uniform(-18.0, 4.0);
                v = r.uniform(-o.side / 2, o.side / 2);
            }
            Vec3 q = ps.point + a * u + b * v;
            double eps = o.boundedNoise ? r.uniform(-0.05, 0.05)
                                         : r.gaussian() * o.noiseSigma;
            q = q + ps.normal * eps;
            if (out) q = q + ps.normal * r.uniform(o.outlierMin, o.outlierMax);
            Vec3 p = Rt.transposed().apply(q - tt);
            pts.push_back(p);
            inl.push_back(out ? 0 : 1);
        }
        c.points[ps.id] = std::move(pts);
        c.inlier[ps.id] = std::move(inl);
    }
    return c;
}

JobConfig cfgFor(const SyntheticCase& c) {
    JobConfig cfg;
    cfg.planes = c.planes;
    cfg.initial = c.initial;
    cfg.hasInitial = true;
    cfg.jobPath = "<selftest>";
    return cfg;
}

Dataset datasetFromCase(const SyntheticCase& c, const std::string& fx = "J1",
                        const std::string& batch = "B1", bool shuffle = false,
                        uint64_t shuffleSeed = 1) {
    Dataset ds;
    Rng sr(shuffleSeed);
    for (const auto& kv : c.points) {
        std::vector<Vec3> pts = kv.second;
        if (shuffle) {
            for (size_t i = pts.size() - 1; i > 0; --i) {
                size_t j = static_cast<size_t>(sr.uniform01() * (i + 1));
                std::swap(pts[i], pts[j]);
            }
        }
        ds.buckets[fx][kv.first].pts = std::move(pts);
        ds.batches[fx].insert(batch);
        ds.rawCounts[fx] += static_cast<int>(kv.second.size());
        ds.totalRecords += static_cast<int>(kv.second.size());
    }
    return ds;
}

const DirResult* findDir(const FixtureResult& fr, const std::string& kind,
                         const std::string& name) {
    for (const DirResult& d : fr.directions)
        if (d.kind == kind && d.name == name) return &d;
    return nullptr;
}

double posePosError(const FixtureResult& fr, const PoseInit& truth) {
    return norm(fr.pose.position - truth.position);
}
double poseRotErrorDeg(const FixtureResult& fr, const PoseInit& truth) {
    return rotationAngleBetween(fr.pose.rotation, truth.rotation) * RAD2DEG;
}

// Standard axis-aligned datum block: three mutually perpendicular faces.
std::vector<PlaneSpec> cubePlanes(double d1 = -70, double d2 = 45, double d3 = -30) {
    return {
        {"P1", "X面", Vec3{d1, 0, 0}, Vec3{1, 0, 0}},
        {"P2", "Y面", Vec3{0, d2, 0}, Vec3{0, 1, 0}},
        {"P3", "Z面", Vec3{0, 0, d3}, Vec3{0, 0, 1}},
    };
}

void testAccuracyStress(uint64_t seed) {
    section("1) 三垂直面 + 同侧反光误点 + 边界初值 (req 2)");
    Rng r(seed ^ 0xA17);
    double worstPos = 0, worstRot = 0;
    int runs = 160;
    for (int i = 0; i < runs; ++i) {
        GenOpts o;
        o.perPlane = 240;
        // The req-2 sample guarantees >=80% valid points, so keep the generated
        // outlier fraction at or below 20%.
        o.outlierFrac = 0.10 + 0.10 * r.uniform01();  // 10-20% one-sided outliers
        o.initNearBoundary = 0.7;
        o.initOnBoundary = (i % 4 == 0);  // every 4th run at exact 10mm / 3deg
        o.clusterEdge = (i % 2 == 0);
        o.boundedNoise = (i % 7 == 0);  // some runs use bounded +-0.05 noise
        SyntheticCase c = makeCase(r, cubePlanes(), o);
        int genInliers = 0;
        for (const auto& kv : c.inlier)
            for (unsigned char v : kv.second) genInliers += v;
        JobConfig cfg = cfgFor(c);
        Dataset ds = datasetFromCase(c);
        FixtureResult fr = calibrateFixture(cfg, "J1", ds);
        check(fr.status == "ok", "run " + std::to_string(i) + " status ok (rank 6), got " +
                                     fr.status + " rank " + std::to_string(fr.rank));
        double pe = posePosError(fr, c.truth);
        double re = poseRotErrorDeg(fr, c.truth);
        worstPos = std::max(worstPos, pe);
        worstRot = std::max(worstRot, re);
        check(pe <= 0.10, "run " + std::to_string(i) + " position error " +
                              std::to_string(pe) + " > 0.10 mm");
        check(re <= 0.02, "run " + std::to_string(i) + " rotation error " +
                              std::to_string(re) + " > 0.02 deg");
        check(fr.accepted >= genInliers - 4,
              "run " + std::to_string(i) + " accepted " + std::to_string(fr.accepted) +
                  " far below generated inliers " + std::to_string(genInliers));
        for (const PlaneReport& p : fr.planes) {
            int nin = p.total;
            auto itM = c.inlier.find(p.id);
            if (itM != c.inlier.end()) {
                nin = 0;
                for (unsigned char v : itM->second) nin += v;
            }
            // The RANSAC/MAD gate must recover essentially every generated
            // inlier (random Bernoulli outlier counts can dip below 80% per
            // plane even when the design targets <=20% outliers).
            check(p.valid >= nin - 2,
                  "run " + std::to_string(i) + " plane " + p.id + " recovered " +
                      std::to_string(p.valid) + " valid vs " + std::to_string(nin) +
                      " generated inliers");
            check(p.rmsDev <= 0.08,
                  "run " + std::to_string(i) + " plane " + p.id + " RMS dev " +
                      std::to_string(p.rmsDev) + " too large");
        }
    }
    std::cout << "  " << runs << " runs; worst position error = " << fnum(worstPos, 5)
              << " mm; worst rotation error = " << fnum(worstRot, 5) << " deg\n";
    check(worstPos <= 0.10, "global worst position " + std::to_string(worstPos));
    check(worstRot <= 0.02, "global worst rotation " + std::to_string(worstRot));
}

void testCoverage(int mcRuns, uint64_t seed) {
    section("2) " + std::to_string(mcRuns) + " 次重复标定的 95% 区间覆盖 (req 5)");
    Rng r(seed ^ 0xC07E);
    // Directions: X/Y/Z position and rotation about X/Y/Z.
    int hitP[3] = {0, 0, 0}, hitR[3] = {0, 0, 0};
    int counted = 0;
    double maxHalfP = 0, maxHalfR = 0;
    for (int i = 0; i < mcRuns; ++i) {
        GenOpts o;
        o.perPlane = 220;
        o.noiseSigma = 0.02;
        o.outlierFrac = 0.15;
        o.initNearBoundary = 0.5;
        SyntheticCase c = makeCase(r, cubePlanes(), o);
        JobConfig cfg = cfgFor(c);
        Dataset ds = datasetFromCase(c);
        FixtureResult fr = calibrateFixture(cfg, "J1", ds);
        if (fr.status != "ok") {
            check(false, "coverage run " + std::to_string(i) + " status " + fr.status);
            continue;
        }
        ++counted;
        Vec3 errR = matrixToRotationVector(c.truth.rotation * fr.pose.rotation.transposed());
        for (int k = 0; k < 3; ++k) {
            const char* nm = k == 0 ? "X" : k == 1 ? "Y" : "Z";
            const DirResult* dp = findDir(fr, "position", nm);
            const DirResult* dr = findDir(fr, "rotation", nm);
            check(dp && dp->determinable && dr && dr->determinable,
                  "coverage run " + std::to_string(i) + " dirs " + nm + " determinable");
            if (!dp || !dr) continue;
            double truthP = c.truth.position[k];
            double estP = fr.pose.position[k];
            if (std::fabs(truthP - estP) <= dp->halfRange) ++hitP[k];
            double errDeg = errR[k] * RAD2DEG;
            if (std::fabs(errDeg) <= dr->halfRange) ++hitR[k];
            maxHalfP = std::max(maxHalfP, dp->halfRange);
            maxHalfR = std::max(maxHalfR, dr->halfRange);
        }
    }
    for (int k = 0; k < 3; ++k) {
        double cp = static_cast<double>(hitP[k]) / counted;
        double cr = static_cast<double>(hitR[k]) / counted;
        std::cout << "  direction " << (k == 0 ? "X" : k == 1 ? "Y" : "Z")
                  << ": position coverage " << fnum(cp * 100, 1) << "% (" << hitP[k]
                  << "/" << counted << "), rotation coverage " << fnum(cr * 100, 1)
                  << "% (" << hitR[k] << "/" << counted << ")\n";
        check(cp >= 0.90 && cp <= 0.98,
              "position " + std::to_string(k) + " coverage " + std::to_string(cp) +
                  " outside [0.90,0.98]");
        check(cr >= 0.90 && cr <= 0.98,
              "rotation " + std::to_string(k) + " coverage " + std::to_string(cr) +
                  " outside [0.90,0.98]");
    }
    std::cout << "  max reported half-width: position " << fnum(maxHalfP, 5)
              << " mm, rotation " << fnum(maxHalfR, 6) << " deg\n";
}

void testIdentifiability(uint64_t seed) {
    section("3) 单面 / 双面 / 近平行面的可确定方向 (req 3)");
    Rng r(seed ^ 0x1D3);

    // --- one plane: Z ---
    {
        GenOpts o;
        o.perPlane = 600;
        o.outlierFrac = 0.15;
        o.randomTruthPose = false;
        o.initPosBound = 2.0;
        o.initAngBoundDeg = 1.0;
        std::vector<PlaneSpec> planes = {{"P1", "底面", Vec3{0, 0, 0}, {0, 0, 1}}};
        SyntheticCase c = makeCase(r, planes, o);
        JobConfig cfg = cfgFor(c);
        Dataset ds = datasetFromCase(c);
        FixtureResult fr = calibrateFixture(cfg, "J1", ds);
        check(fr.rank == 3, "single plane rank should be 3, got " +
                                std::to_string(fr.rank));
        check(fr.status == "partial", "single plane status partial");
        const DirResult* px = findDir(fr, "position", "X");
        const DirResult* py = findDir(fr, "position", "Y");
        const DirResult* pz = findDir(fr, "position", "Z");
        const DirResult* rx = findDir(fr, "rotation", "X");
        const DirResult* ry = findDir(fr, "rotation", "Y");
        const DirResult* rz = findDir(fr, "rotation", "Z");
        check(px && !px->determinable, "single plane: sliding along X must be undetermined");
        check(py && !py->determinable, "single plane: sliding along Y must be undetermined");
        check(pz && pz->determinable, "single plane: normal displacement Z determined");
        check(rx && rx->determinable, "single plane: tilt about X determined");
        check(ry && ry->determinable, "single plane: tilt about Y determined");
        check(rz && !rz->determinable, "single plane: spin about normal Z undetermined");
        check(!fr.undetermined.empty(), "single plane: undetermined motions listed");
        // Constrained direction accuracy stays tight.
        check(std::fabs(fr.pose.position.z - 0.0) < 0.05,
              "single plane normal position error " + std::to_string(std::fabs(fr.pose.position.z)));
        std::cout << "  one-plane: Z pos half=" << fnum(pz ? pz->halfRange : -1, 5)
                  << " mm; tilt X half=" << fnum(rx ? rx->halfRange : -1, 6)
                  << " deg\n";
    }

    // --- two perpendicular planes: Z and X; intersection = Y ---
    {
        GenOpts o;
        o.perPlane = 500;
        o.outlierFrac = 0.15;
        o.randomTruthPose = false;
        o.initPosBound = 2.0;
        o.initAngBoundDeg = 1.0;
        std::vector<PlaneSpec> planes = {
            {"P1", "底面", Vec3{0, 0, 0}, {0, 0, 1}},
            {"P2", "侧面", Vec3{0, 0, 0}, {1, 0, 0}},
        };
        SyntheticCase c = makeCase(r, planes, o);
        JobConfig cfg = cfgFor(c);
        Dataset ds = datasetFromCase(c);
        FixtureResult fr = calibrateFixture(cfg, "J1", ds);
        check(fr.rank == 5, "two orthogonal planes rank should be 5, got " +
                                std::to_string(fr.rank));
        const DirResult* py = findDir(fr, "position", "Y");
        const DirResult* px = findDir(fr, "position", "X");
        const DirResult* pz = findDir(fr, "position", "Z");
        check(py && !py->determinable, "two planes: displacement along intersection Y undetermined");
        check(px && px->determinable, "two planes: X normal constrained");
        check(pz && pz->determinable, "two planes: Z normal constrained");
        for (const char* nm : {"X", "Y", "Z"}) {
            const DirResult* rd = findDir(fr, "rotation", nm);
            check(rd && rd->determinable, "two planes: rotation about " + std::string(nm) +
                                              " determined");
        }
        // Auto intersection direction tagged and flagged.
        bool foundIntersection = false;
        for (const DirResult& d : fr.directions)
            for (const auto& t : d.tags)
                if (t.rfind("intersection:", 0) == 0 && d.kind == "position" &&
                    !d.determinable)
                    foundIntersection = true;
        check(foundIntersection, "two planes: auto intersection direction flagged");
        std::cout << "  two-plane: Y (intersection) undetermined; constrained half ranges"
                     " X=" << fnum(px->halfRange, 5) << " Z=" << fnum(pz->halfRange, 5)
                  << " mm\n";
    }

    // --- three near-parallel planes: weak directions must show large ranges ---
    {
        GenOpts o;
        o.perPlane = 700;
        o.outlierFrac = 0.12;
        o.randomTruthPose = false;
        o.initPosBound = 3.0;
        o.initAngBoundDeg = 1.5;
        double alpha = 4.0 * DEG2RAD;
        double beta = 3.0 * DEG2RAD;
        std::vector<PlaneSpec> planes = {
            {"P1", "近平行面1", Vec3{0, 0, 0}, {0, 0, 1}},
            {"P2", "近平行面2", Vec3{60 * std::sin(alpha), 0, 60 * std::cos(alpha)},
             normalized(Vec3{std::sin(alpha), 0, std::cos(alpha)})},
            {"P3", "近平行面3", Vec3{0, 90 * std::sin(beta), 90 * std::cos(beta)},
             normalized(Vec3{0, std::sin(beta), std::cos(beta)})},
        };
        SyntheticCase c = makeCase(r, planes, o);
        JobConfig cfg = cfgFor(c);
        Dataset ds = datasetFromCase(c);
        FixtureResult fr = calibrateFixture(cfg, "J1", ds);
        check(fr.rank == 6, "near-parallel set should still be full rank 6, got " +
                                std::to_string(fr.rank));
        const DirResult* px = findDir(fr, "position", "X");
        const DirResult* py = findDir(fr, "position", "Y");
        const DirResult* pz = findDir(fr, "position", "Z");
        const DirResult* rz = findDir(fr, "rotation", "Z");
        const DirResult* rx = findDir(fr, "rotation", "X");
        check(px && px->determinable && py && py->determinable && pz && pz->determinable,
              "near-parallel: all axes nominally determinable (finite weak info)");
        if (px && pz) {
            std::cout << "  parallel: pos half X=" << fnum(px->halfRange, 5)
                      << " Y=" << fnum(py->halfRange, 5)
                      << " Z=" << fnum(pz->halfRange, 6) << " mm; ratio X/Z="
                      << fnum(px->halfRange / std::max(1e-12, pz->halfRange), 1) << "\n";
            check(px->halfRange > 8.0 * pz->halfRange,
                  "near-parallel weak X uncertainty should be >> strong Z");
            check(py->halfRange > 6.0 * pz->halfRange,
                  "near-parallel weak Y uncertainty should be >> strong Z");
        }
        if (rz && rx) {
            std::cout << "  parallel: rot half Z=" << fnum(rz->halfRange, 6)
                      << " deg; X=" << fnum(rx->halfRange, 6)
                      << " deg; ratio Z/X="
                      << fnum(rz->halfRange / std::max(1e-12, rx->halfRange), 1) << "\n";
            check(rz->halfRange > 3.0 * rx->halfRange,
                  "near-parallel common-normal spin should be the weak rotation");
        }
    }
}

void testCoordinateAndOrder(uint64_t seed) {
    section("4) 十亿毫米原点 / 米-毫米 / 坐标轴置换 / 批次打乱 (req 4, req 5)");
    Rng r(seed ^ 0xC04D);
    GenOpts o;
    o.perPlane = 300;
    o.outlierFrac = 0.15;
    o.initNearBoundary = 0.6;
    SyntheticCase c = makeCase(r, cubePlanes(), o);
    JobConfig cfg = cfgFor(c);

    // Reference run on canonical points.
    Dataset ds0 = datasetFromCase(c);
    FixtureResult f0 = calibrateFixture(cfg, "J1", ds0);
    check(f0.poseValid && f0.rank == 6, "reference canonical calibration ok");

    // (a) Baked 1e9-mm origin offset in the raw coordinates + matching pose.
    {
        Vec3 O{1.0e9, -2.0e9, 5.0e8};
        SyntheticCase big = c;
        for (auto& kv : big.points)
            for (Vec3& p : kv.second) p = p + O;
        big.truth.position = c.truth.position - c.truth.rotation.apply(O);
        big.initial.position = c.initial.position - c.initial.rotation.apply(O);
        JobConfig cfgBig = cfgFor(big);
        Dataset dsBig = datasetFromCase(big);
        FixtureResult fb = calibrateFixture(cfgBig, "J1", dsBig);
        double re = poseRotErrorDeg(fb, big.truth);
        // The raw huge-frame translation is lever-amplified by R error at
        // |O|~1e9; the requirement is that the same physical readings restore
        // to the common coordinate within tolerance. Undo the known point
        // shift: t_canon = t_big + R_big O, and compare with the canonical
        // reference run f0 (same readings without the offset).
        Vec3 tRestored = fb.pose.position + fb.pose.rotation.apply(O);
        double dPosRestore = norm(tRestored - f0.pose.position);
        double dRotRestore = rotationAngleBetween(fb.pose.rotation, f0.pose.rotation) *
                             RAD2DEG;
        double peTruth = norm(tRestored - c.truth.position);
        std::cout << "  baked 1e9 offset: raw rot err=" << fnum(re, 6) << " deg; "
                  << "restored vs reference dpos=" << fnum(dPosRestore, 10)
                  << " mm drot=" << fnum(dRotRestore, 10)
                  << " deg; restored vs truth pos=" << fnum(peTruth, 6) << " mm\n";
        check(re <= 0.002, "huge-origin raw rotation error " + std::to_string(re));
        check(dPosRestore <= 1e-3,
              "huge-origin restoration position drift " + std::to_string(dPosRestore));
        check(dRotRestore <= 1e-5,
              "huge-origin restoration rotation drift " + std::to_string(dRotRestore));
        check(fb.accepted == f0.accepted, "huge-origin accepted count differs");
    }

    // (b) Encoded through a coordinate spec: meters + cyclic axis permutation
    //     + large origin, applied via the real ingestion path.
    {
        CoordSpec cs;
        cs.present = true;
        cs.unitScale = 1000.0;  // stored numbers are meters
        // canonical m = A * (1000 * r) + O, A cyclic: m=(s_z, s_x, s_y)
        cs.axes.m[0][0] = 0; cs.axes.m[0][1] = 0; cs.axes.m[0][2] = 1;
        cs.axes.m[1][0] = 1; cs.axes.m[1][1] = 0; cs.axes.m[1][2] = 0;
        cs.axes.m[2][0] = 0; cs.axes.m[2][1] = 1; cs.axes.m[2][2] = 0;
        cs.origin = {1.234e9, -7.89e8, 4.56e8};
        JobConfig cfg2 = cfg;
        cfg2.coords["Bm"] = cs;
        Dataset dsEnc;
        for (const auto& kv : c.points) {
            for (const Vec3& m : kv.second) {
                Vec3 d = m - cs.origin;
                Vec3 rawMm = cs.axes.transposed().apply(d);  // A^T (m-O)
                Vec3 r = rawMm / cs.unitScale;                // meters
                ReadingRec rec{"J1", "Bm", kv.first, r};
                ingestRecord(rec, cfg2, dsEnc);
            }
        }
        FixtureResult fe = calibrateFixture(cfg2, "J1", dsEnc);
        double dp = norm(fe.pose.position - f0.pose.position);
        double dr = rotationAngleBetween(fe.pose.rotation, f0.pose.rotation) * RAD2DEG;
        std::cout << "  m/perm/origin encoding vs canonical: dpos=" << fnum(dp, 10)
                  << " mm, drot=" << fnum(dr, 10) << " deg; counts "
                  << fe.accepted << " vs " << f0.accepted << "\n";
        check(dp <= 0.005, "encoded variant position diff " + std::to_string(dp));
        check(dr <= 0.002, "encoded variant rotation diff " + std::to_string(dr));
        check(fe.accepted == f0.accepted, "encoded accepted count mismatch");
        check(fe.rank == f0.rank, "encoded rank mismatch");
    }

    // (c) Batch repartition + arrival shuffle: rebuild with shuffled bucket order
    //     and different batch ids; results must match tightly.
    {
        Dataset dsSh = datasetFromCase(c, "J1", "Bnew", true, seed ^ 0x5EED);
        FixtureResult fs = calibrateFixture(cfg, "J1", dsSh);
        double dp = norm(fs.pose.position - f0.pose.position);
        double dr = rotationAngleBetween(fs.pose.rotation, f0.pose.rotation) * RAD2DEG;
        std::cout << "  shuffled arrival: dpos=" << fnum(dp, 12)
                  << " mm, drot=" << fnum(dr, 12) << " deg; counts "
                  << fs.accepted << " vs " << f0.accepted << "\n";
        check(dp <= 1e-6, "shuffle position drift " + std::to_string(dp));
        check(dr <= 1e-6, "shuffle rotation drift " + std::to_string(dr));
        check(fs.accepted == f0.accepted, "shuffle accepted count mismatch");
        bool dirsMatch = fs.directions.size() == f0.directions.size();
        if (dirsMatch) {
            for (size_t i = 0; i < f0.directions.size(); ++i) {
                if (f0.directions[i].determinable != fs.directions[i].determinable)
                    dirsMatch = false;
                if (f0.directions[i].determinable) {
                    double tol = 1e-9 * std::max(1.0, f0.directions[i].halfRange);
                    if (std::fabs(f0.directions[i].halfRange -
                                  fs.directions[i].halfRange) > tol)
                        dirsMatch = false;
                }
            }
        }
        check(dirsMatch, "shuffle direction/uncertainty report mismatch");
    }
}

void testMathSanity() {
    section("0) 数值原语 sanity");
    check(std::fabs(studentTQuantile(0.975, 100000) - 1.959964) < 1e-4,
          "large-df t quantile should approach 1.96");
    check(std::fabs(studentTQuantile(0.975, 10) - 2.228139) < 1e-4,
          "t_0.975,10 should be 2.228");
    Mat3 R = rotationVectorToMatrix(Vec3{0.3, -0.7, 1.1});
    Mat3 I = R * R.transposed();
    for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j)
            check(std::fabs(I.m[i][j] - (i == j ? 1 : 0)) < 1e-12,
                  "rotation matrix orthonormal at " + std::to_string(i) + "," +
                      std::to_string(j));
    Vec3 w = matrixToRotationVector(R);
    Mat3 R2 = rotationVectorToMatrix(w);
    check(rotationAngleBetween(R, R2) < 1e-12, "rotvec round trip");
}

}  // namespace

int runSelfTests(int mcRuns, uint64_t seed) {
    std::cout << "probe-calib self test (seed=" << seed << ", mcRuns=" << mcRuns << ")\n";
    testMathSanity();
    testAccuracyStress(seed);
    testCoverage(mcRuns, seed);
    testIdentifiability(seed);
    testCoordinateAndOrder(seed);

    std::cout << "\n============================================================\n";
    std::cout << "checks=" << g_checks << " failures=" << g_failures << "\n";
    if (g_failures == 0) std::cout << "SELF TEST PASSED\n";
    else std::cout << "SELF TEST FAILED\n";
    return g_failures == 0 ? 0 : 1;
}

}  // namespace pcal
