#include "engine.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <numeric>
#include <sstream>

namespace pcal {

static std::string fnumDbg(double v) {
    char buf[48];
    std::snprintf(buf, sizeof(buf), "%.6g", v);
    return buf;
}

// ---------------------------------------------------------------------------
// JSON helpers for config parsing
// ---------------------------------------------------------------------------

static Vec3 jsonVec3(const Json& j, const Vec3& fallback = {0, 0, 0}) {
    const Json* a = j.is("array") ? &j : j.find("value");
    if (!a || !a->is("array") || a->array.size() < 3) return fallback;
    return {a->array[0].asNumber(), a->array[1].asNumber(), a->array[2].asNumber()};
}

// Parse an axes specification: flat 9 numbers, 3 rows of 3, or a permutation
// string such as "zyx" (canonical component i = scaled raw component named
// by the i-th character). Signed permutations via the matrix form.
static Mat3 parseAxes(const Json& j) {
    Mat3 A = Mat3::identity();
    if (j.is("string")) {
        std::string s = j.asString();
        // Strip spaces; support forms like "x,-y,z"? Keep simple: chars xyz with
        // optional leading '-' per component written as e.g. "-x y z" is messy;
        // accept "xyz"/"zyx" etc and also strings like "x,-y,z" split by commas.
        if (s.size() == 3 && s.find_first_of("xyzXYZ") != std::string::npos) {
            for (int i = 0; i < 3; ++i) {
                char c = std::tolower(static_cast<unsigned char>(s[i]));
                int col = c == 'x' ? 0 : (c == 'y' ? 1 : 2);
                A.m[i][0] = A.m[i][1] = A.m[i][2] = 0.0;
                A.m[i][col] = 1.0;
            }
            return A;
        }
        // Comma separated signed axes, e.g. "x,-y,z".
        std::vector<std::string> parts;
        std::stringstream ss(s);
        std::string part;
        while (std::getline(ss, part, ',')) parts.push_back(part);
        if (parts.size() == 3) {
            A = Mat3::zero();
            for (int i = 0; i < 3; ++i) {
                std::string token = parts[i];
                double sign = 1.0;
                size_t k = 0;
                while (k < token.size() && (token[k] == ' ')) ++k;
                if (k < token.size() && token[k] == '-') { sign = -1.0; ++k; }
                else if (k < token.size() && token[k] == '+') ++k;
                char c = k < token.size() ? static_cast<char>(std::tolower(
                              static_cast<unsigned char>(token[k]))) : 'x';
                int col = c == 'x' ? 0 : (c == 'y' ? 1 : 2);
                A.m[i][col] = sign;
            }
            return A;
        }
        throw std::runtime_error("unsupported axes specification: " + s);
    }
    if (j.is("array")) {
        if (j.array.size() == 9) {
            for (int i = 0; i < 3; ++i)
                for (int k = 0; k < 3; ++k) A.m[i][k] = j.array[i * 3 + k].asNumber();
            return A;
        }
        if (j.array.size() == 3 && j.array[0].is("array")) {
            for (int i = 0; i < 3; ++i)
                for (int k = 0; k < 3; ++k) A.m[i][k] = j.array[i].array[k].asNumber();
            return A;
        }
    }
    return A;
}

static CoordSpec parseCoordSpec(const Json& j) {
    CoordSpec c;
    c.present = true;
    const Json* unit = j.find("unit");
    if (unit) {
        if (unit->is("string")) {
            std::string u = unit->asString();
            if (u == "mm" || u == "millimeter" || u == "millimetre") c.unitScale = 1.0;
            else if (u == "m" || u == "meter" || u == "metre") c.unitScale = 1000.0;
            else c.unitScale = unit->asNumber(1.0);
        } else {
            c.unitScale = unit->asNumber(1.0);  // mm per unit
        }
    }
    const Json* axes = j.find("axes");
    if (axes) c.axes = parseAxes(*axes);
    const Json* origin = j.find("origin");
    if (origin) c.origin = jsonVec3(*origin);
    const Json* originMm = j.find("origin_mm");
    if (originMm) c.origin = jsonVec3(*originMm);
    return c;
}

static PoseInit parsePose(const Json& j, const CoordSpec* coordOverride) {
    PoseInit pose;
    const Json* pos = j.find("position");
    if (!pos) pos = j.find("position_mm");
    if (!pos) pos = j.find("origin");
    if (pos) pose.position = jsonVec3(*pos);

    const Json* ori = j.find("orientation");
    if (ori && ori->is("object")) {
        std::string kind = ori->find("kind") ? ori->at("kind").asString("rotvec_deg")
                                              : "rotvec_deg";
        const Json* val = ori->find("value");
        if (!val) val = ori->find("matrix");
        if (!val) val = ori->find("vector");
        if (!val) val = ori->find("quaternion");
        if (kind == "matrix" || (val && val->is("array") && val->array.size() == 9)) {
            if (val && val->is("array") && val->array.size() == 9) {
                for (int i = 0; i < 3; ++i)
                    for (int k = 0; k < 3; ++k)
                        pose.rotation.m[i][k] = val->array[i * 3 + k].asNumber();
            }
        } else if (kind == "quat_xyzw" || kind == "quaternion") {
            if (val && val->is("array") && val->array.size() == 4) {
                pose.rotation = quatXYZWToMatrix({val->array[0].asNumber(),
                                                  val->array[1].asNumber(),
                                                  val->array[2].asNumber(),
                                                  val->array[3].asNumber()});
            }
        } else if (kind == "euler_xyz_deg") {
            if (val) pose.rotation = eulerXYZDegToMatrix(jsonVec3(*val));
        } else if (kind == "rotvec_rad") {
            if (val) pose.rotation = rotationVectorToMatrix(jsonVec3(*val));
        } else {  // rotvec_deg (default)
            if (val) {
                Vec3 w = jsonVec3(*val) * DEG2RAD;
                pose.rotation = rotationVectorToMatrix(w);
            }
        }
    } else if (ori && ori->is("array")) {
        // Bare 9-number matrix.
        if (ori->array.size() == 9) {
            for (int i = 0; i < 3; ++i)
                for (int k = 0; k < 3; ++k)
                    pose.rotation.m[i][k] = ori->array[i * 3 + k].asNumber();
        }
    }

    // Optional coordinate convention attached directly to the pose. The pose
    // position is a point in the raw frame (same point transform as readings);
    // the orientation maps raw-frame directions to the standard frame, so the
    // canonical rotation is R_c = R_raw * A^T.
    const Json* pc = j.find("coordinate");
    if (pc && pc->is("object")) {
        CoordSpec cs = parseCoordSpec(*pc);
        pose.position = cs.axes * (pose.position * cs.unitScale) + cs.origin;
        pose.rotation = pose.rotation * cs.axes.transposed();
    }
    if (coordOverride && coordOverride->present) {
        pose.position = coordOverride->axes * (pose.position * coordOverride->unitScale) +
                         coordOverride->origin;
        pose.rotation = pose.rotation * coordOverride->axes.transposed();
    }
    return pose;
}

JobConfig loadJobConfig(const std::string& jobPath) {
    JobConfig cfg;
    cfg.jobPath = jobPath;
    std::ifstream in(jobPath, std::ios::binary);
    if (!in) throw std::runtime_error("cannot open job file: " + jobPath);
    std::stringstream ss;
    ss << in.rdbuf();
    std::string text = ss.str();
    Json root = Json::parse(text);

    {
        std::string p = jobPath;
        size_t slash = p.find_last_of("/\\");
        cfg.baseDir = (slash == std::string::npos) ? "." : p.substr(0, slash);
    }

    const Json* stdj = root.find("standard");
    const Json* planesJ = stdj ? stdj->find("planes") : root.find("standard_planes");
    if (!planesJ) planesJ = root.find("planes");
    if (!planesJ || !planesJ->is("array"))
        throw std::runtime_error("job.json must contain standard.planes");
    for (const Json& pj : planesJ->array) {
        PlaneSpec ps;
        ps.id = pj.find("id") ? pj.at("id").asString() : pj.find("name") ? pj.at("name").asString()
                                                                         : ("P" + std::to_string(cfg.planes.size() + 1));
        ps.name = pj.find("name") ? pj.at("name").asString() : ps.id;
        const Json* pt = pj.find("point");
        if (!pt) pt = pj.find("position");
        if (pt) ps.point = jsonVec3(*pt);
        const Json* nm = pj.find("normal");
        if (!nm) nm = pj.find("orientation");
        if (nm) ps.normal = normalized(jsonVec3(*nm, {0, 0, 1}));
        if (norm(ps.normal) < 0.5) ps.normal = {0, 0, 1};
        cfg.planes.push_back(ps);
    }
    if (cfg.planes.empty()) throw std::runtime_error("standard.planes is empty");

    const Json* initJ = root.find("initial_pose");
    if (!initJ) initJ = root.find("initial");
    if (initJ && initJ->is("object")) {
        const Json* cref = initJ->find("coordinate_ref");
        if (cref && cref->is("string")) {
            // Coordinate map is parsed below; resolution happens after it loads.
            (void)cref->asString();
        }
        cfg.initial = parsePose(*initJ, nullptr);
        cfg.hasInitial = true;
    }

    const Json* dirsJ = root.find("directions");
    if (dirsJ && dirsJ->is("array")) {
        for (const Json& dj : dirsJ->array) {
            DirSpec d;
            d.name = dj.find("name") ? dj.at("name").asString() : "dir";
            Vec3 ax;
            if (dj.find("vector")) ax = jsonVec3(dj.at("vector"));
            else if (dj.find("axis")) ax = jsonVec3(dj.at("axis"));
            else ax = jsonVec3(dj);
            d.axis = normalized(ax);
            d.tags.push_back("user:" + d.name);
            cfg.directions.push_back(d);
        }
    }

    const Json* coordsJ = root.find("coordinates");
    if (coordsJ && coordsJ->is("object")) {
        for (const auto& kv : coordsJ->object) {
            CoordSpec cs = parseCoordSpec(kv.second);
            cfg.coords[kv.first] = cs;
            // Also allow "fixture|batch" keys; same map lookup fallback handles it.
            cfg.coordsFixt[kv.first] = cs;
        }
    }

    // Resolve initial_pose.coordinate_ref now that the coordinate map exists.
    if (initJ && initJ->is("object")) {
        const Json* cref = initJ->find("coordinate_ref");
        if (cref && cref->is("string")) {
            auto it = cfg.coords.find(cref->asString());
            if (it != cfg.coords.end()) {
                const CoordSpec& cs = it->second;
                cfg.initial.position = cs.axes * (cfg.initial.position * cs.unitScale) + cs.origin;
                cfg.initial.rotation = cfg.initial.rotation * cs.axes.transposed();
            }
        }
    }

    const Json* fxJ = root.find("fixtures");
    if (fxJ && fxJ->is("object")) {
        for (const auto& kv : fxJ->object) {
            const Json& fj = kv.second;
            if (fj.find("initial_pose") && fj.at("initial_pose").is("object")) {
                PoseInit pi = parsePose(fj.at("initial_pose"), nullptr);
                const Json* cref = fj.at("initial_pose").find("coordinate_ref");
                if (cref && cref->is("string")) {
                    auto it = cfg.coords.find(cref->asString());
                    if (it != cfg.coords.end()) {
                        const CoordSpec& cs = it->second;
                        pi.position = cs.axes * (pi.position * cs.unitScale) + cs.origin;
                        pi.rotation = pi.rotation * cs.axes.transposed();
                    }
                }
                cfg.fixtureInitial[kv.first] = pi;
            }
            const Json* fdirs = fj.find("directions");
            if (fdirs && fdirs->is("array")) {
                std::vector<DirSpec> ds;
                for (const Json& dj : fdirs->array) {
                    DirSpec d;
                    d.name = dj.find("name") ? dj.at("name").asString() : "dir";
                    Vec3 ax = dj.find("vector") ? jsonVec3(dj.at("vector"))
                                                : jsonVec3(dj.find("axis") ? *dj.find("axis") : dj);
                    d.axis = normalized(ax);
                    d.tags.push_back("user:" + d.name);
                    ds.push_back(d);
                }
                cfg.fixtureDirections[kv.first] = std::move(ds);
            }
        }
    }

    const Json* rf = root.find("reading_files");
    if (rf && rf->is("array")) {
        for (const Json& f : rf->array) cfg.readingFiles.push_back(f.asString());
    }
    return cfg;
}

CoordSpec resolveCoord(const JobConfig& cfg, const std::string& fixture,
                       const std::string& batch) {
    std::string compound = fixture + "|" + batch;
    auto it = cfg.coordsFixt.find(compound);
    if (it != cfg.coordsFixt.end()) return it->second;
    it = cfg.coords.find(batch);
    if (it != cfg.coords.end()) return it->second;
    return CoordSpec{};  // identity mm
}

// ---------------------------------------------------------------------------
// Ingestion
// ---------------------------------------------------------------------------

static std::string pickString(const Json& j, std::initializer_list<const char*> keys,
                               const std::string& def = "") {
    for (const char* k : keys) {
        const Json* v = j.find(k);
        if (v && (v->is("string") || v->is("number"))) return v->asString();
    }
    return def;
}

static bool extractRecord(const Json& j, ReadingRec& rec) {
    if (!j.is("object")) return false;
    rec.fixture = pickString(j, {"fixture", "fixture_id", "fixtureId", "setup", "setup_id",
                                 "clamp", "clamp_id", "装夹编号", "装夹"});
    rec.batch = pickString(j, {"batch", "batch_id", "batchId", "batch_no", "批", "批次"});
    rec.plane = pickString(j, {"plane", "plane_id", "planeId", "datum", "datum_id",
                               "基准面", "基准面编号", "面编号"});
    const Json* p = j.find("p");
    if (!p) p = j.find("point");
    if (!p) p = j.find("xyz");
    if (!p) p = j.find("coordinates");
    if (p && p->is("array") && p->array.size() >= 3) {
        rec.p = {p->array[0].asNumber(), p->array[1].asNumber(), p->array[2].asNumber()};
        return true;
    }
    const Json* x = j.find("x");
    const Json* y = j.find("y");
    const Json* z = j.find("z");
    if (x && y && z) {
        rec.p = {x->asNumber(), y->asNumber(), z->asNumber()};
        return true;
    }
    return false;
}

void ingestRecord(const ReadingRec& recIn, const JobConfig& cfg, Dataset& ds) {
    ReadingRec rec = recIn;
    CoordSpec cs = resolveCoord(cfg, rec.fixture, rec.batch);
    rec.p = cs.axes * (rec.p * cs.unitScale) + cs.origin;

    ds.totalRecords++;
    if (rec.fixture.empty()) rec.fixture = "_default";
    if (rec.batch.empty()) rec.batch = "_";
    if (rec.plane.empty()) rec.plane = "_";

    auto& fxMap = ds.buckets[rec.fixture];
    fxMap[rec.plane].pts.push_back(rec.p);
    ds.batches[rec.fixture].insert(rec.batch);
    ds.rawCounts[rec.fixture]++;
}

static int ingestJsonLines(const std::string& path, const JobConfig& cfg, Dataset& ds,
                           int& badLines) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw std::runtime_error("cannot open reading file: " + path);
    int n = 0;
    std::string line;
    size_t lineno = 0;
    while (std::getline(in, line)) {
        ++lineno;
        if (line.empty()) continue;
        // Trim BOM / whitespace-only lines.
        size_t first = line.find_first_not_of(" \t\r\n\xef\xbb\xbf");
        if (first == std::string::npos) continue;
        if (line[first] != '{' && line[first] != '[') {
            // Allow a bare JSON array spanning lines? Not in JSONL contract.
            continue;
        }
        try {
            Json j = Json::parse(line);
            if (j.is("array") && !j.object.empty()) {
                // A line that is itself an array of records.
                for (const Json& e : j.array) {
                    ReadingRec rec;
                    if (extractRecord(e, rec)) { ingestRecord(rec, cfg, ds); ++n; }
                    else ++badLines;
                }
            } else {
                ReadingRec rec;
                if (extractRecord(j, rec)) { ingestRecord(rec, cfg, ds); ++n; }
                else { ++badLines; ds.parseWarnings.push_back(
                           path + ":" + std::to_string(lineno) + " record missing coordinates"); }
            }
        } catch (const std::exception& e) {
            ++badLines;
            ds.parseWarnings.push_back(path + ":" + std::to_string(lineno) + " " + e.what());
        }
    }
    return n;
}

static int ingestWholeJson(const std::string& path, const JobConfig& cfg, Dataset& ds) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw std::runtime_error("cannot open reading file: " + path);
    std::stringstream ss;
    ss << in.rdbuf();
    Json root = Json::parse(ss.str());
    const Json* arr = nullptr;
    if (root.is("array")) arr = &root;
    else if (root.is("object")) {
        arr = root.find("readings");
        if (!arr) arr = root.find("records");
        if (!arr) arr = root.find("points");
    }
    if (!arr || !arr->is("array"))
        throw std::runtime_error(path + ": no readings array found");
    int n = 0;
    for (const Json& e : arr->array) {
        ReadingRec rec;
        if (extractRecord(e, rec)) { ingestRecord(rec, cfg, ds); ++n; }
        else ds.parseWarnings.push_back(path + ": unreadable record");
    }
    return n;
}

int ingestReadingFile(const std::string& path, const JobConfig& cfg, Dataset& ds) {
    std::string lower = path;
    std::transform(lower.begin(), lower.end(), lower.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    bool jsonl = lower.size() >= 6 &&
                 (lower.rfind(".jsonl") == lower.size() - 6 ||
                  lower.rfind(".ndjson") == lower.size() - 7 ||
                  lower.rfind(".jsonl.gz") != std::string::npos);
    if (jsonl) {
        int bad = 0;
        int n = ingestJsonLines(path, cfg, ds, bad);
        return n;
    }
    return ingestWholeJson(path, cfg, ds);
}

// ---------------------------------------------------------------------------
// Robust per-plane fit: deterministic RANSAC consensus (fixed-seed candidates
// plus evenly spaced structured triples) with a tight inlier band, followed by
// MAD-gated PCA refinement. The verifiable regime has tight valid points
// (|deviation| <= ~0.05 mm) and reflected outliers >= 1 mm away, so a 0.25 mm
// consensus band separates them; the subsequent data-driven gate handles the
// final effective-point decision.
// ---------------------------------------------------------------------------

PlaneFit robustFitPlane(const std::vector<Vec3>& pts, const Vec3& normalHint) {
    PlaneFit pf;
    const int N = static_cast<int>(pts.size());
    pf.total = N;
    if (N < 8) {
        pf.warning = "too few points (" + std::to_string(N) + ")";
        return pf;
    }

    Vec3 hint = normalized(normalHint);
    if (norm(hint) < 0.5) hint = {0.0, 0.0, 1.0};

    auto pcaPlane = [&](const std::vector<unsigned char>& sel, Vec3& nOut,
                        double& dOut, Vec3* centroidOut) -> bool {
        double sx = 0, sy = 0, sz = 0;
        long long cnt = 0;
        for (int i = 0; i < N; ++i) {
            if (!sel[i]) continue;
            sx += pts[i].x; sy += pts[i].y; sz += pts[i].z; ++cnt;
        }
        if (cnt < 6) return false;
        Vec3 c{sx / cnt, sy / cnt, sz / cnt};
        double C[3][3] = {{0, 0, 0}, {0, 0, 0}, {0, 0, 0}};
        for (int i = 0; i < N; ++i) {
            if (!sel[i]) continue;
            Vec3 v = pts[i] - c;
            C[0][0] += v.x * v.x; C[0][1] += v.x * v.y; C[0][2] += v.x * v.z;
            C[1][1] += v.y * v.y; C[1][2] += v.y * v.z;
            C[2][2] += v.z * v.z;
        }
        C[1][0] = C[0][1]; C[2][0] = C[0][2]; C[2][1] = C[1][2];
        double eigval[3]; double V[3][3];
        jacobiEigen<3>(C, eigval, V);
        nOut = normalized({V[0][2], V[1][2], V[2][2]});  // smallest eigenvalue
        if (dot(nOut, hint) < 0) nOut = -nOut;
        dOut = dot(nOut, c);
        if (centroidOut) *centroidOut = c;
        return true;
    };

    // ---- deterministic RANSAC consensus ----
    const double RANSAC_THR = 0.25;  // mm, between inlier noise and outliers
    const double MIN_CROSS = 100.0;  // min |(p1-p0)x(p2-p0)|, mm^2
    Rng rr(0x51A7E001ULL ^ static_cast<uint64_t>(N) * 0x9E3779B97F4A7C15ULL);
    int bestCnt = -1;
    double bestSse = 1e300;
    Vec3 bestN = hint;
    double bestD = 0.0;

    auto consider = [&](Vec3 n, double d) {
        double ln = norm(n);
        if (ln < 0.5) return;
        n = n / ln;
        if (dot(n, hint) < 0.0) { n = -n; d = -d; }
        int cnt = 0;
        double sse = 0.0;
        for (int i = 0; i < N; ++i) {
            double e = dot(n, pts[i]) - d;
            if (std::fabs(e) <= RANSAC_THR) { ++cnt; sse += e * e; }
        }
        if (cnt > bestCnt || (cnt == bestCnt && sse < bestSse)) {
            bestCnt = cnt; bestSse = sse; bestN = n; bestD = d;
        }
    };

    // Structured triples from evenly spaced indices (large, well-conditioned
    // triangles; independent of the fixed RNG stream).
    int q[5] = {0, N / 4, N / 2, (3 * N) / 4, N - 1};
    for (int a = 0; a < 5; ++a)
        for (int b = a + 1; b < 5; ++b)
            for (int cc = b + 1; cc < 5; ++cc) {
                Vec3 v1 = pts[q[b]] - pts[q[a]];
                Vec3 v2 = pts[q[cc]] - pts[q[a]];
                Vec3 n = cross(v1, v2);
                if (norm(n) < MIN_CROSS) continue;
                consider(n, dot(normalized(n), pts[q[a]]));
            }
    // Fixed-seed random triples (deterministic for a given N/order).
    const int NCAND = 180;
    for (int cand = 0; cand < NCAND; ++cand) {
        int i = static_cast<int>(rr.uniform01() * N);
        int j = static_cast<int>(rr.uniform01() * N);
        int k = static_cast<int>(rr.uniform01() * N);
        if (i == j || j == k || i == k) continue;
        Vec3 v1 = pts[j] - pts[i];
        Vec3 v2 = pts[k] - pts[i];
        Vec3 n = cross(v1, v2);
        if (norm(n) < MIN_CROSS) continue;
        consider(n, dot(normalized(n), pts[i]));
    }

    Vec3 n = bestN;
    double d = bestD;
    if (bestCnt < std::max(8, N / 3)) {
        // Consensus too weak (degenerate geometry / unusual noise): anchor on
        // the supplied hint normal and a high-breakdown median offset.
        std::vector<double> proj(N);
        for (int i = 0; i < N; ++i) proj[i] = dot(hint, pts[i]);
        n = hint;
        d = medianOf(proj);
    }

    // ---- iterative MAD-gated PCA refinement on the consensus ----
    std::vector<double> resid(N);
    std::vector<unsigned char> keep(N, 0);
    double scale = 1e-7;
    for (int it = 0; it < 8; ++it) {
        for (int i = 0; i < N; ++i) resid[i] = dot(n, pts[i]) - d;
        double med = medianOf(resid);
        std::vector<double> absdev(N);
        for (int i = 0; i < N; ++i) absdev[i] = std::fabs(resid[i] - med);
        double mad = medianOf(absdev);
        scale = 1.4826 * mad;
        if (!(scale > 0.0) || scale < 1e-7) scale = 1e-7;
        double gate = 4.5 * scale;
        int cnt = 0;
        for (int i = 0; i < N; ++i) {
            keep[i] = (std::fabs(resid[i] - med) <= gate) ? 1 : 0;
            cnt += keep[i];
        }
        if (cnt < 8) break;
        Vec3 nNew; double dNew;
        if (!pcaPlane(keep, nNew, dNew, nullptr)) break;
        double ang = std::acos(std::max(-1.0, std::min(1.0, dot(n, nNew))));
        n = nNew;
        d = dNew;
        if (ang < 1e-10) break;
    }

    // Final residuals / robust scale / effective-point gate.
    pf.keep.assign(N, 0);
    for (int i = 0; i < N; ++i) resid[i] = dot(n, pts[i]) - d;
    double med = medianOf(resid);
    std::vector<double> absdev(N);
    for (int i = 0; i < N; ++i) absdev[i] = std::fabs(resid[i] - med);
    double mad = medianOf(absdev);
    scale = 1.4826 * mad;
    if (!(scale > 0.0) || scale < 1e-7) {
        double rms = 0;
        for (double r : resid) rms += r * r;
        scale = std::max(1e-7, std::sqrt(rms / N));
    }
    double gate = 4.5 * scale;
    int valid = 0;
    for (int i = 0; i < N; ++i) {
        if (std::fabs(resid[i] - med) <= gate) { pf.keep[i] = 1; ++valid; }
        else pf.keep[i] = 0;
    }
    // Safety net: never return fewer than the RANSAC consensus core.
    if (valid < std::min(8, N) || (bestCnt > 0 && valid < std::min(bestCnt, N))) {
        std::vector<double> absr(N);
        for (int i = 0; i < N; ++i) absr[i] = std::fabs(resid[i]);
        int hh = std::max(8, static_cast<int>(std::lround(0.8 * N)));
        std::nth_element(absr.begin(), absr.begin() + (hh - 1), absr.end());
        double thr = absr[hh - 1];
        valid = 0;
        for (int i = 0; i < N; ++i)
            if (std::fabs(resid[i]) <= thr) { pf.keep[i] = 1; ++valid; }
            else pf.keep[i] = 0;
    }

    // In-plane spread (RMS radius about the kept centroid).
    double cx = 0, cy = 0, cz = 0;
    for (int i = 0; i < N; ++i)
        if (pf.keep[i]) { cx += pts[i].x; cy += pts[i].y; cz += pts[i].z; }
    if (valid > 0) { cx /= valid; cy /= valid; cz /= valid; }
    double acc = 0;
    for (int i = 0; i < N; ++i) {
        if (!pf.keep[i]) continue;
        Vec3 v = pts[i] - Vec3{cx, cy, cz};
        double inplane2 = norm2(v) - dot(n, v) * dot(n, v);
        acc += std::max(0.0, inplane2);
    }
    pf.spread = valid > 1 ? std::sqrt(acc / valid) : 0.0;
    pf.normalM = n;
    pf.offsetM = d;
    pf.scale = scale;
    pf.valid = valid;
    pf.ok = valid >= 8;
    if (!pf.ok) pf.warning = "robust fit kept too few points";
    return pf;
}

// ---------------------------------------------------------------------------
// Direction evaluation against the final normal-equation eigensystem
// ---------------------------------------------------------------------------

DirectionEval evalDirection(const double H[6][6], const double eigval[6],
                            const double V[6][6], int rank, double sigma,
                            double tcrit, const double z[6]) {
    DirectionEval e;
    (void)H;
    double zNorm2 = 0;
    for (int i = 0; i < 6; ++i) zNorm2 += z[i] * z[i];
    if (zNorm2 < 1e-300) return e;
    double proj = 0;
    double var = 0;
    for (int k = 0; k < 6; ++k) {
        if (eigval[k] <= 0 || k >= rank) continue;
        double ck = 0;
        for (int i = 0; i < 6; ++i) ck += z[i] * V[i][k];
        proj += ck * ck;
        var += ck * ck / eigval[k];
    }
    e.projectedFraction = proj / zNorm2;
    // Any meaningful component in the nullspace => the requested coordinate is
    // not identifiable (its uncertainty is unbounded).
    e.determinable = e.projectedFraction >= 1.0 - 1e-6;
    if (e.determinable) {
        e.halfRange = tcrit * sigma * std::sqrt(std::max(0.0, var));
    }
    return e;
}

// ---------------------------------------------------------------------------
// Fixture calibration
// ---------------------------------------------------------------------------

namespace {

struct PlaneWork {
    const PlaneSpec* spec = nullptr;
    const Bucket* bucket = nullptr;
    PlaneFit fit;
};

// Accumulate H = J^T J, g = J^T r and SSE over the accepted inliers of all
// planes at pose (R,u) in a CENTERED reading frame: p_s = p - c and
// q = R p_s + u (equivalently q = R p + t with t = u - R c). Centering keeps
// Jacobian lever arms well conditioned even when raw coordinates sit 1e9 mm
// from the artifact. Parameter x = [du(3); theta(3)] with
// R <- exp(theta) R, u <- u + du. The row Jacobian is [n | (R p_s) x n].
void accumulate(const std::vector<PlaneWork>& works, const Vec3& center,
                const Mat3& R, const Vec3& u,
                double H[6][6], double g[6], double& sse, int& m) {
    for (int i = 0; i < 6; ++i) {
        for (int j = 0; j < 6; ++j) H[i][j] = 0;
        g[i] = 0;
    }
    sse = 0;
    m = 0;
    for (const PlaneWork& pw : works) {
        const PlaneSpec& ps = *pw.spec;
        const std::vector<Vec3>& pts = pw.bucket->pts;
        const std::vector<unsigned char>& keep = pw.fit.keep;
        for (int i = 0; i < static_cast<int>(pts.size()); ++i) {
            if (!keep[i]) continue;
            Vec3 rp = R.apply(pts[i] - center);
            Vec3 q = rp + u;
            double r = dot(ps.normal, q) - dot(ps.normal, ps.point);
            Vec3 jrot = cross(rp, ps.normal);
            double J[6] = {ps.normal.x, ps.normal.y, ps.normal.z,
                           jrot.x, jrot.y, jrot.z};
            for (int a = 0; a < 6; ++a) {
                g[a] += J[a] * r;
                for (int b = 0; b < 6; ++b) H[a][b] += J[a] * J[b];
            }
            sse += r * r;
            ++m;
        }
    }
}

double sseAt(const std::vector<PlaneWork>& works, const Vec3& center,
             const Mat3& R, const Vec3& u) {
    double sse = 0;
    for (const PlaneWork& pw : works) {
        const PlaneSpec& ps = *pw.spec;
        const std::vector<Vec3>& pts = pw.bucket->pts;
        for (int i = 0; i < static_cast<int>(pts.size()); ++i) {
            if (!pw.fit.keep[i]) continue;
            Vec3 q = R.apply(pts[i] - center) + u;
            double r = dot(ps.normal, q) - dot(ps.normal, ps.point);
            sse += r * r;
        }
    }
    return sse;
}

}  // namespace

FixtureResult calibrateFixture(const JobConfig& cfg, const std::string& fixtureId,
                               const Dataset& ds) {
    FixtureResult res;
    res.fixtureId = fixtureId;
    auto fxIt = ds.buckets.find(fixtureId);
    if (fxIt == ds.buckets.end()) {
        res.status = "insufficient";
        res.warnings.push_back("no readings for fixture");
        return res;
    }
    const auto& fxMap = fxIt->second;
    auto batchIt = ds.batches.find(fixtureId);
    if (batchIt != ds.batches.end())
        res.batches.assign(batchIt->second.begin(), batchIt->second.end());
    res.totalReadings = ds.rawCounts.count(fixtureId) ? ds.rawCounts.at(fixtureId) : 0;

    PoseInit pi = cfg.initial;
    auto piIt = cfg.fixtureInitial.find(fixtureId);
    if (piIt != cfg.fixtureInitial.end()) pi = piIt->second;
    res.pose = pi;

    // ---- robust per-plane fits ----
    std::vector<PlaneWork> works;
    for (const PlaneSpec& ps : cfg.planes) {
        auto bIt = fxMap.find(ps.id);
        if (bIt == fxMap.end() || bIt->second.pts.empty()) {
            PlaneReport pr;
            pr.id = ps.id; pr.name = ps.name;
            res.planes.push_back(std::move(pr));
            res.warnings.push_back("基准面 " + ps.id + " 没有读数");
            continue;
        }
        PlaneWork pw;
        pw.spec = &ps;
        pw.bucket = &bIt->second;
        Vec3 nHint = pi.rotation.transposed().apply(ps.normal);
        pw.fit = robustFitPlane(pw.bucket->pts, nHint);
        if (!pw.fit.ok) {
            res.warnings.push_back("基准面 " + ps.id + " 稳健拟合失败: " + pw.fit.warning);
            PlaneReport pr;
            pr.id = ps.id; pr.name = ps.name;
            pr.total = pw.fit.total; pr.valid = pw.fit.valid;
            pr.rejected = pr.total - pr.valid;
            pr.robustSigma = pw.fit.scale;
            pr.spread = pw.fit.spread;
            res.planes.push_back(std::move(pr));
            continue;
        }
        if (pw.fit.valid / static_cast<double>(pw.fit.total) < 0.80)
            res.warnings.push_back("基准面 " + ps.id + " 有效点比例 " +
                                   std::to_string(pw.fit.valid /
                                                 static_cast<double>(pw.fit.total)) +
                                   " 低于 0.80");
        if (pw.fit.spread < 20.0)
            res.warnings.push_back("基准面 " + ps.id + " 有效点展开半径仅 " +
                                   std::to_string(pw.fit.spread) + " mm，朝向约束偏弱");
        works.push_back(std::move(pw));
    }

    for (const PlaneWork& pw : works) {
        res.accepted += pw.fit.valid;
        res.rejected += pw.fit.total - pw.fit.valid;
    }

    if (works.empty() || res.accepted < 6) {
        res.status = "insufficient";
        res.warnings.push_back("没有任何基准面获得足够有效点，无法校准");
        return res;
    }

    // ---- internal centering for numerical conditioning with huge origins ----
    Vec3 center{0.0, 0.0, 0.0};
    long long centerCount = 0;
    for (const auto& kv : fxMap)
        for (const Vec3& p : kv.second.pts) { center += p; ++centerCount; }
    if (centerCount > 0) center = center / static_cast<double>(centerCount);

    // ---- joint Gauss-Newton with rank-aware eigen solve + line search ----
    // u is the translation in the centered frame: q = R (p - center) + u.
    // The reported original-frame translation is t = u - R center.
    Mat3 R = pi.rotation;
    Vec3 u = pi.position + R.apply(center);
    Vec3 tOrig = pi.position;
    double H[6][6], g[6];
    double sse = 0;
    int m = 0;
    int rank = 0;
    double eigval[6] = {0, 0, 0, 0, 0, 0};
    double V[6][6] = {{0}};

    for (int iter = 0; iter < 25; ++iter) {
        accumulate(works, center, R, u, H, g, sse, m);
        double Hc[6][6];
        std::memcpy(Hc, H, sizeof(H));
        jacobiEigen<6>(Hc, eigval, V);
        double lambdaMax = eigval[0] > 0 ? eigval[0] : 0.0;
        const double REL = 1e-11;
        rank = 0;
        for (int k = 0; k < 6; ++k)
            if (eigval[k] > lambdaMax * REL) ++rank;
        if (rank == 0) break;

        // Rank-aware Gauss-Newton step; an optional Levenberg-Marquardt
        // damping factor is added to the diagonal for ill-conditioned states.
        auto solveStep = [&](double damping, double dx[6]) {
            double Hd[6][6];
            std::memcpy(Hd, H, sizeof(H));
            for (int i = 0; i < 6; ++i)
                Hd[i][i] += damping * std::max(1.0, std::fabs(H[i][i]));
            double ev[6]; double Vv[6][6];
            jacobiEigen<6>(Hd, ev, Vv);
            for (int i = 0; i < 6; ++i) dx[i] = 0.0;
            for (int k = 0; k < 6; ++k) {
                if (ev[k] <= 0.0) continue;
                double gk = 0;
                for (int i = 0; i < 6; ++i) gk += Vv[i][k] * g[i];
                double xk = -gk / ev[k];
                for (int i = 0; i < 6; ++i) dx[i] += Vv[i][k] * xk;
            }
        };

        double dx[6] = {0, 0, 0, 0, 0, 0};
        solveStep(0.0, dx);
        double stepT = std::sqrt(dx[0] * dx[0] + dx[1] * dx[1] + dx[2] * dx[2]);
        double stepR = std::sqrt(dx[3] * dx[3] + dx[4] * dx[4] + dx[5] * dx[5]);
        if (std::getenv("PCAL_DEBUG_GN")) {
            std::cerr << "GN iter=" << iter << " m=" << m << " rank=" << rank
                      << " sse=" << fnumDbg(sse) << " stepT=" << fnumDbg(stepT)
                      << " stepR=" << fnumDbg(stepR) << "\n";
        }
        if (stepT < 1e-11 && stepR < 1e-13) break;

        // Backtracking line search along the GN direction; if the pure GN
        // direction fails (rare far-from-solution states), retry with LM
        // damping and smaller steps.
        Mat3 Rtry; Vec3 utry; double sseTry = sse;
        bool acceptedStep = false;
        double usedAlpha = 0, usedDamp = 0;
        const double alphas[7] = {1.0, 0.5, 0.25, 0.125, 0.0625, 0.03125, 0.015625};
        for (double damp : {0.0, 1e-4, 1e-2, 1.0, 100.0}) {
            double dxd[6];
            solveStep(damp, dxd);
            for (double alpha : alphas) {
                Vec3 theta{dxd[3] * alpha, dxd[4] * alpha, dxd[5] * alpha};
                Rtry = rotationVectorToMatrix(theta) * R;
                utry = u + Vec3{dxd[0] * alpha, dxd[1] * alpha, dxd[2] * alpha};
                sseTry = sseAt(works, center, Rtry, utry);
                if (std::isfinite(sseTry) && sseTry <= sse * (1.0 + 1e-10)) {
                    acceptedStep = true;
                    usedAlpha = alpha;
                    usedDamp = damp;
                    dx[0] = dxd[0]; dx[1] = dxd[1]; dx[2] = dxd[2];
                    dx[3] = dxd[3]; dx[4] = dxd[4]; dx[5] = dxd[5];
                    break;
                }
            }
            if (acceptedStep) break;
        }
        if (std::getenv("PCAL_DEBUG_GN")) {
            std::cerr << "   linesearch accepted=" << acceptedStep
                      << " alpha=" << usedAlpha << " damp=" << usedDamp
                      << " sseTry=" << fnumDbg(sseTry) << "\n";
        }
        if (!acceptedStep) {
            if (std::getenv("PCAL_DEBUG_DESC")) {
                double gd = 0;
                for (int i = 0; i < 6; ++i) gd += g[i] * dx[i];
                std::cerr << "NO-LS desc: gd=" << fnumDbg(gd) << "\n";
            }
            // No descent found; keep the current pose and finish.
            break;
        }
        R = Rtry;
        u = utry;
        if (stepT < 1e-9 && stepR < 1e-11) break;
    }

    // ---- final covariance / uncertainty in the REPORTED pose convention ----
    // The solve runs in centered coordinates x_s=[du;theta]. The reported pose
    // uses x_o=[dt;theta] with t = u - R center and dt = du + K theta,
    // K = skew(R center); hence x_o = T x_s, T = [[I,K],[0,I]], and
    // T^{-1} = [[I,-K],[0,I]]. The Fisher matrix in the reported convention is
    // H_o = T^{-T} H_s T^{-1}; eigen-decompose it for rank, covariance and
    // direction identifiability so projection tests use natural axis vectors.
    accumulate(works, center, R, u, H, g, sse, m);
    Mat3 Kmat = skew(R.apply(center));
    double Ti[6][6] = {{0}};  // T^{-1}
    for (int i = 0; i < 6; ++i) Ti[i][i] = 1.0;
    for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) Ti[i][3 + j] = -Kmat.m[i][j];
    double Ho[6][6] = {{0}};  // T^{-T} H_s T^{-1}
    for (int i = 0; i < 6; ++i)
        for (int j = 0; j < 6; ++j) {
            double s = 0;
            for (int p = 0; p < 6; ++p)
                for (int q = 0; q < 6; ++q)
                    s += Ti[p][i] * H[p][q] * Ti[q][j];
            Ho[i][j] = s;
        }
    double Hoc[6][6];
    std::memcpy(Hoc, Ho, sizeof(Ho));
    jacobiEigen<6>(Hoc, eigval, V);
    double lambdaMax = eigval[0] > 0 ? eigval[0] : 0.0;
    const double REL = 1e-11;
    rank = 0;
    for (int k = 0; k < 6; ++k)
        if (eigval[k] > lambdaMax * REL) ++rank;
    int dof = std::max(1, m - rank);
    double sigma = std::sqrt(std::max(0.0, sse / dof));
    double tcrit = studentTQuantile(0.975, static_cast<double>(dof));

    tOrig = u - R.apply(center);
    res.pose.rotation = R;
    res.pose.position = tOrig;
    res.poseValid = true;
    res.rank = rank;
    res.dof = dof;
    res.sigma = sigma;
    res.status = (rank == 6) ? "ok" : (rank >= 3 ? "partial" : "insufficient");

    auto directionWidth = [&](const Vec3& axis, bool rotation) -> DirectionEval {
        double z[6] = {axis.x, axis.y, axis.z, 0, 0, 0};
        if (rotation) { z[0] = z[1] = z[2] = 0; z[3] = axis.x; z[4] = axis.y; z[5] = axis.z; }
        DirectionEval e;
        double proj = 0, var = 0;
        for (int k = 0; k < 6; ++k) {
            if (eigval[k] <= 0 || k >= rank) continue;
            double ck = 0;
            for (int i = 0; i < 6; ++i) ck += z[i] * V[i][k];
            proj += ck * ck;
            var += ck * ck / eigval[k];
        }
        e.projectedFraction = proj;  // z is a unit axis vector
        e.determinable = proj >= 1.0 - 1e-6;
        if (e.determinable) e.halfRange = tcrit * sigma * std::sqrt(std::max(0.0, var));
        return e;
    };

    // ---- per-plane report statistics against the reference datum ----
    for (const PlaneWork& pw : works) {
        const PlaneSpec& ps = *pw.spec;
        PlaneReport pr;
        pr.id = ps.id;
        pr.name = ps.name;
        pr.total = pw.fit.total;
        pr.valid = pw.fit.valid;
        pr.rejected = pr.total - pr.valid;
        pr.validFraction = pr.total ? static_cast<double>(pr.valid) / pr.total : 0;
        pr.robustSigma = pw.fit.scale;
        pr.fittedNormalM = pw.fit.normalM;
        pr.fittedOffsetM = pw.fit.offsetM;
        pr.spread = pw.fit.spread;
        pr.keep = pw.fit.keep;
        double sum = 0, sum2 = 0, maxAbs = 0;
        for (int i = 0; i < static_cast<int>(pw.bucket->pts.size()); ++i) {
            if (!pw.fit.keep[i]) continue;
            Vec3 q = R.apply(pw.bucket->pts[i]) + tOrig;
            double r = dot(ps.normal, q) - dot(ps.normal, ps.point);
            sum += r;
            sum2 += r * r;
            maxAbs = std::max(maxAbs, std::fabs(r));
        }
        pr.meanDev = sum / pr.valid;
        pr.rmsDev = std::sqrt(sum2 / pr.valid);
        pr.maxAbsDev = maxAbs;
        res.planes.push_back(std::move(pr));
    }
    // Keep planes that had no data/fit in spec order: we appended missing/failed
    // ones first during the spec loop but successful ones afterwards; reorder.
    std::map<std::string, size_t> order;
    for (size_t i = 0; i < cfg.planes.size(); ++i) order[cfg.planes[i].id] = i;
    std::sort(res.planes.begin(), res.planes.end(), [&](const PlaneReport& a,
                                                          const PlaneReport& b) {
        return order.count(a.id) && order.count(b.id) ? order[a.id] < order[b.id]
                                                     : a.id < b.id;
    });

    // ---- direction list: user axes (or XYZ) + geometry-derived axes ----
    std::vector<DirSpec> axes;
    auto addAxis = [&](const std::string& name, const Vec3& ax, const std::string& tag) {
        Vec3 a = normalized(ax);
        if (norm(a) < 0.5) return;
        for (auto& ex : axes) {
            if (std::fabs(dot(normalized(ex.axis), a)) > 1.0 - 1e-7) {
                // Parallel axis already present: merge the geometry tag so the
                // report can still identify e.g. "Y = intersection P1|P2".
                ex.tags.push_back(tag);
                return;
            }
        }
        axes.push_back(DirSpec{name, a, {tag}});
    };
    const std::vector<DirSpec>& userDirs =
        cfg.fixtureDirections.count(fixtureId) ? cfg.fixtureDirections.at(fixtureId)
                                               : cfg.directions;
    if (userDirs.empty()) {
        addAxis("X", {1, 0, 0}, "user:X");
        addAxis("Y", {0, 1, 0}, "user:Y");
        addAxis("Z", {0, 0, 1}, "user:Z");
    } else {
        for (const DirSpec& d : userDirs)
            for (const auto& tg : d.tags) addAxis(d.name, d.axis, tg);
    }
    for (const PlaneSpec& ps : cfg.planes) {
        bool hasPts = fxMap.find(ps.id) != fxMap.end();
        if (hasPts) addAxis("法线·" + ps.id, ps.normal, "plane-normal:" + ps.id);
    }
    for (size_t a = 0; a < cfg.planes.size(); ++a) {
        for (size_t b = a + 1; b < cfg.planes.size(); ++b) {
            const PlaneSpec& pa = cfg.planes[a];
            const PlaneSpec& pb = cfg.planes[b];
            Vec3 l = cross(pa.normal, pb.normal);
            if (norm(l) > 1e-6) {
                addAxis("交线·" + pa.id + "×" + pb.id, normalized(l),
                        "intersection:" + pa.id + "|" + pb.id);
            }
        }
    }

    for (const DirSpec& d : axes) {
        DirectionEval ep = directionWidth(d.axis, false);
        DirectionEval er = directionWidth(d.axis, true);

        DirResult dp;
        dp.name = d.name; dp.kind = "position"; dp.axis = d.axis;
        dp.tags = d.tags;
        dp.determinable = ep.determinable;
        dp.center = dot(d.axis, tOrig);
        if (ep.determinable) {
            dp.halfRange = ep.halfRange;
        } else {
            dp.reason = "该方向落在法方程零空间内：读数几何没有约束该位移分量，"
                        "95% 范围无界（报告保留初始值，不给出虚假小误差）";
        }
        res.directions.push_back(std::move(dp));

        DirResult dr;
        dr.name = d.name; dr.kind = "rotation"; dr.axis = d.axis;
        dr.tags = d.tags;
        dr.determinable = er.determinable;
        dr.center = 0.0;
        if (er.determinable) {
            dr.halfRange = er.halfRange * RAD2DEG;
        } else {
            dr.reason = "该转轴落在法方程零空间内：几何没有约束绕此轴的转角，"
                        "95% 范围无界";
        }
        res.directions.push_back(std::move(dr));
    }

    // ---- explicit undetermined motions from the nullspace basis ----
    // eigval/V here are the original-pose Fisher system H_o, so its null
    // eigenvectors directly give the unconstrained [dt; theta] directions.
    for (int k = rank; k < 6; ++k) {
        if (eigval[k] > lambdaMax * REL) continue;
        Vec3 zt{V[0][k], V[1][k], V[2][k]};
        Vec3 zr{V[3][k], V[4][k], V[5][k]};
        double nt = norm(zt), nr = norm(zr);
        UndeterminedMotion um;
        if (nt >= nr) {
            um.kind = "translation";
            um.axis = normalized(zt);
            um.description = "沿方向 (" + std::to_string(um.axis.x) + "," +
                             std::to_string(um.axis.y) + "," + std::to_string(um.axis.z) +
                             ") 的平移无法由当前面约束确定";
        } else {
            um.kind = "rotation";
            um.axis = normalized(zr);
            um.description = "绕方向 (" + std::to_string(um.axis.x) + "," +
                             std::to_string(um.axis.y) + "," + std::to_string(um.axis.z) +
                             ") 的转角无法由当前面约束确定";
        }
        // Deduplicate near-parallel entries.
        bool dup = false;
        for (const auto& u : res.undetermined)
            if (u.kind == um.kind && std::fabs(dot(u.axis, um.axis)) > 1.0 - 1e-6) {
                dup = true; break;
            }
        if (!dup) res.undetermined.push_back(std::move(um));
    }

    if (rank < 6) {
        res.warnings.push_back("几何秩为 " + std::to_string(rank) +
                               "/6：存在无法确定的运动方向，见 uncertainty_95");
    }
    return res;
}

JobResult calibrateAll(const JobConfig& cfg, const Dataset& ds) {
    JobResult out;
    out.parseWarnings = ds.parseWarnings;
    for (const auto& kv : ds.buckets) {
        try {
            out.fixtures.push_back(calibrateFixture(cfg, kv.first, ds));
        } catch (const std::exception& e) {
            FixtureResult fr;
            fr.fixtureId = kv.first;
            fr.status = "insufficient";
            fr.warnings.push_back(std::string("calibration failed: ") + e.what());
            out.fixtures.push_back(std::move(fr));
        }
    }
    std::sort(out.fixtures.begin(), out.fixtures.end(),
              [](const FixtureResult& a, const FixtureResult& b) {
                  return a.fixtureId < b.fixtureId;
              });
    return out;
}

}  // namespace pcal
