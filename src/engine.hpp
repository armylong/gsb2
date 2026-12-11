// Calibration engine: ingestion / coordinate normalization / robust plane fit /
// joint 6-DOF pose estimation with rank-aware 95% uncertainty.
#pragma once

#include "json.hpp"
#include "math3d.hpp"

#include <map>
#include <set>
#include <string>
#include <vector>

namespace pcal {

struct CoordSpec {
    bool present = false;
    double unitScale = 1.0;          // mm per stored unit (mm -> 1, m -> 1000)
    Mat3 axes = Mat3::identity();    // signed permutation: canonical = axes * (scale * raw)
    Vec3 origin{0.0, 0.0, 0.0};       // additive translation in canonical mm
};

struct PlaneSpec {
    std::string id;
    std::string name;
    Vec3 point{0.0, 0.0, 0.0};  // a point on the reference plane (mm, standard frame)
    Vec3 normal{0.0, 0.0, 1.0};
};

struct PoseInit {
    Vec3 position{0.0, 0.0, 0.0};  // maps canonical reading frame -> standard frame (mm)
    Mat3 rotation = Mat3::identity();
};

struct DirSpec {
    std::string name;
    Vec3 axis{1.0, 0.0, 0.0};
    std::vector<std::string> tags;
};

struct JobConfig {
    std::string jobPath;
    std::string baseDir;
    std::vector<PlaneSpec> planes;
    PoseInit initial;
    bool hasInitial = false;
    std::vector<DirSpec> directions;  // empty => default X/Y/Z
    std::map<std::string, CoordSpec> coords;        // key: batch id
    std::map<std::string, CoordSpec> coordsFixt;    // key: fixture + "|" + batch
    std::map<std::string, PoseInit> fixtureInitial;
    std::map<std::string, std::vector<DirSpec>> fixtureDirections;
    std::vector<std::string> readingFiles;  // paths as written in job.json
};

struct ReadingRec {
    std::string fixture;
    std::string batch;
    std::string plane;
    Vec3 p{0, 0, 0};
};

struct Bucket {
    std::vector<Vec3> pts;
};

struct Dataset {
    // fixture id -> plane id -> points in the fixture's canonical reading frame
    std::map<std::string, std::map<std::string, Bucket>> buckets;
    std::map<std::string, std::set<std::string>> batches;
    std::map<std::string, int> rawCounts;
    std::vector<std::string> parseWarnings;
    int totalRecords = 0;
};

struct PlaneFit {
    bool ok = false;
    int total = 0;
    int valid = 0;
    Vec3 normalM{0, 0, 1};  // robust plane normal in canonical reading frame
    double offsetM = 0.0;   // normalM . p = offsetM
    double scale = 0.0;     // robust residual sigma (mm)
    double spread = 0.0;    // RMS in-plane radius about centroid (mm)
    std::vector<unsigned char> keep;
    std::string warning;
};

struct DirResult {
    std::string name;
    std::string kind;  // "position" | "rotation"
    Vec3 axis{1, 0, 0};
    bool determinable = false;
    double halfRange = 0.0;  // mm for position, degrees for rotation
    double center = 0.0;     // position component along axis (mm); 0 for rotation correction
    std::string reason;
    std::vector<std::string> tags;
};

struct PlaneReport {
    std::string id;
    std::string name;
    int total = 0;
    int valid = 0;
    int rejected = 0;
    double validFraction = 0.0;
    double meanDev = 0.0;
    double rmsDev = 0.0;
    double maxAbsDev = 0.0;
    double robustSigma = 0.0;
    Vec3 fittedNormalM{0, 0, 1};
    double fittedOffsetM = 0.0;
    double spread = 0.0;
    std::vector<unsigned char> keep;  // retained for optional detailed output
};

struct UndeterminedMotion {
    std::string kind;  // "translation" | "rotation"
    Vec3 axis{0, 0, 0};
    std::string description;
};

struct FixtureResult {
    std::string fixtureId;
    std::vector<std::string> batches;
    std::string status = "insufficient";  // ok | partial | insufficient
    int totalReadings = 0;
    int accepted = 0;
    int rejected = 0;
    int rank = 0;
    int dof = 0;
    double sigma = 0.0;
    PoseInit pose;  // calibrated pose (same convention as input initial pose)
    bool poseValid = false;
    std::vector<PlaneReport> planes;
    std::vector<DirResult> directions;
    std::vector<UndeterminedMotion> undetermined;
    std::vector<std::string> warnings;
};

struct JobResult {
    std::vector<FixtureResult> fixtures;
    std::vector<std::string> parseWarnings;
};

// ---- config ----
JobConfig loadJobConfig(const std::string& jobPath);

// ---- ingestion ----
// Read one JSONL/NDJSON file (or a small JSON array/object file) and append.
int ingestReadingFile(const std::string& path, const JobConfig& cfg, Dataset& ds);
void ingestRecord(const ReadingRec& rec, const JobConfig& cfg, Dataset& ds);
CoordSpec resolveCoord(const JobConfig& cfg, const std::string& fixture,
                       const std::string& batch);

// ---- fitting / calibration ----
PlaneFit robustFitPlane(const std::vector<Vec3>& pts, const Vec3& normalHint);
FixtureResult calibrateFixture(const JobConfig& cfg, const std::string& fixtureId,
                               const Dataset& ds);
JobResult calibrateAll(const JobConfig& cfg, const Dataset& ds);

// Evaluate a 6-vector direction z=[translation(3); rotation(3)] against the
// final normal-equation eigensystem. Returns determinability + 95% half width.
struct DirectionEval {
    bool determinable = false;
    double halfRange = 0.0;
    double projectedFraction = 0.0;
};
DirectionEval evalDirection(const double H[6][6], const double eigval[6],
                             const double V[6][6], int rank, double sigma,
                             double tcrit, const double z[6]);

// ---- helpers used by self tests / generators ----
// Build a synthetic three-orthogonal-plane problem in canonical coordinates.
struct SyntheticCase {
    std::vector<PlaneSpec> planes;
    PoseInit truth;
    PoseInit initial;
    std::map<std::string, std::vector<Vec3>> points;  // plane id -> canonical pts
    std::map<std::string, std::vector<unsigned char>> inlier;
};

}  // namespace pcal
