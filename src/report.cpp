#include "report.hpp"

#include <cstdio>
#include <ctime>
#include <iomanip>
#include <sstream>
#include <string>

namespace pcal {

static std::string fnum(double v, int prec = 6) {
    if (!std::isfinite(v)) return "NA";
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", prec, v);
    return buf;
}

static Json vecJson(const Vec3& v) {
    Json a = Json::makeArray();
    a.push(Json(v.x)); a.push(Json(v.y)); a.push(Json(v.z));
    return a;
}

static Json matJson(const Mat3& R) {
    Json a = Json::makeArray();
    for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) a.push(Json(R.m[i][j]));
    return a;
}

Json buildReportJson(const JobConfig& cfg, const JobResult& result) {
    Json root = Json::makeObject();
    root.set("tool", Json("probe-calib"));
    root.set("schema_version", Json(1));
    root.set("job", Json(cfg.jobPath));
    root.set("note", Json("pose maps normalized reading coordinates into the "
                          "standard/datum coordinate frame; uncertainties are "
                          "two-sided 95% Student-t half ranges"));

    Json fxArr = Json::makeArray();
    for (const FixtureResult& fr : result.fixtures) {
        Json fx = Json::makeObject();
        fx.set("fixture_id", Json(fr.fixtureId));
        fx.set("status", Json(fr.status));
        Json batches = Json::makeArray();
        for (const auto& b : fr.batches) batches.push(Json(b));
        fx.set("batches", std::move(batches));
        fx.set("total_readings", Json(fr.totalReadings));
        fx.set("accepted_readings", Json(fr.accepted));
        fx.set("rejected_readings", Json(fr.rejected));
        fx.set("geometry_rank", Json(fr.rank));
        fx.set("degrees_of_freedom", Json(fr.dof));
        fx.set("residual_sigma_mm", Json(fr.sigma));

        Json pose = Json::makeObject();
        pose.set("position_mm", vecJson(fr.pose.position));
        pose.set("rotation_matrix_rowmajor", matJson(fr.pose.rotation));
        Vec3 rv = matrixToRotationVector(fr.pose.rotation) * RAD2DEG;
        pose.set("rotation_vector_deg", vecJson(rv));
        pose.set("euler_intrinsic_xyz_deg",
                 vecJson(matrixToEulerXYZDeg(fr.pose.rotation)));
        auto q = matrixToQuatXYZW(fr.pose.rotation);
        Json qa = Json::makeArray();
        for (double v : q) qa.push(Json(v));
        pose.set("quaternion_xyzw", std::move(qa));
        fx.set("calibrated_pose", std::move(pose));

        Json planes = Json::makeArray();
        for (const PlaneReport& pr : fr.planes) {
            Json p = Json::makeObject();
            p.set("plane_id", Json(pr.id));
            p.set("name", Json(pr.name));
            p.set("total_points", Json(pr.total));
            p.set("valid_points", Json(pr.valid));
            p.set("rejected_points", Json(pr.rejected));
            p.set("valid_fraction", Json(pr.validFraction));
            Json dev = Json::makeObject();
            dev.set("mean_signed_mm", Json(pr.meanDev));
            dev.set("rms_mm", Json(pr.rmsDev));
            dev.set("max_abs_mm", Json(pr.maxAbsDev));
            dev.set("robust_sigma_mm", Json(pr.robustSigma));
            p.set("deviation_to_datum_mm", std::move(dev));
            p.set("fitted_normal_in_reading_frame", vecJson(pr.fittedNormalM));
            p.set("fitted_offset_mm", Json(pr.fittedOffsetM));
            p.set("inplane_spread_rms_mm", Json(pr.spread));
            planes.push(std::move(p));
        }
        fx.set("planes", std::move(planes));

        Json unc = Json::makeObject();
        unc.set("confidence", Json(0.95));
        unc.set("method", Json("joint weighted-free least squares on robust "
                               "inliers; covariance sigma^2 (J^T J)^+ with "
                               "Student-t multiplier; rank from relative "
                               "singular/eigen cutoff 1e-11"));
        unc.set("sigma_mm", Json(fr.sigma));
        unc.set("dof", Json(fr.dof));
        unc.set("rank", Json(fr.rank));

        Json dirs = Json::makeArray();
        for (const DirResult& d : fr.directions) {
            Json dj = Json::makeObject();
            dj.set("name", Json(d.name));
            dj.set("kind", Json(d.kind));
            dj.set("axis", vecJson(d.axis));
            dj.set("determinable", Json(d.determinable));
            dj.set("center", Json(d.center));
            if (d.determinable) {
                if (d.kind == "position") {
                    dj.set("half_range_mm", Json(d.halfRange));
                    Json iv = Json::makeArray();
                    iv.push(Json(d.center - d.halfRange));
                    iv.push(Json(d.center + d.halfRange));
                    dj.set("interval_mm", std::move(iv));
                } else {
                    dj.set("half_range_deg", Json(d.halfRange));
                    Json iv = Json::makeArray();
                    iv.push(Json(-d.halfRange));
                    iv.push(Json(d.halfRange));
                    dj.set("interval_deg_about_axis", std::move(iv));
                }
            } else {
                dj.set(d.kind == "position" ? "half_range_mm" : "half_range_deg",
                       Json(nullptr));
                dj.set("interval", Json(nullptr));
                dj.set("reason", Json(d.reason));
            }
            Json tags = Json::makeArray();
            for (const auto& t : d.tags) tags.push(Json(t));
            dj.set("tags", std::move(tags));
            dirs.push(std::move(dj));
        }
        unc.set("directions", std::move(dirs));

        Json und = Json::makeArray();
        for (const UndeterminedMotion& u : fr.undetermined) {
            Json uj = Json::makeObject();
            uj.set("motion", Json(u.kind));
            uj.set("axis", vecJson(u.axis));
            uj.set("description", Json(u.description));
            und.push(std::move(uj));
        }
        unc.set("undetermined_motions", std::move(und));
        fx.set("uncertainty_95", std::move(unc));

        Json warns = Json::makeArray();
        for (const auto& w : fr.warnings) warns.push(Json(w));
        fx.set("warnings", std::move(warns));
        fxArr.push(std::move(fx));
    }
    root.set("fixtures", std::move(fxArr));

    Json pw = Json::makeArray();
    for (const auto& w : result.parseWarnings) pw.push(Json(w));
    root.set("parse_warnings", std::move(pw));
    return root;
}

std::string renderTextReport(const JobConfig& cfg, const JobResult& result) {
    std::ostringstream out;
    out << "============================================================\n";
    out << " 三维测头-标准件 本地复核报告\n";
    out << " 任务: " << cfg.jobPath << "\n";
    out << " 基准面: " << cfg.planes.size() << " 个; 装夹结果: "
        << result.fixtures.size() << " 组\n";
    out << "============================================================\n";

    for (const FixtureResult& fr : result.fixtures) {
        out << "\n------------------------------------------------------------\n";
        out << "装夹编号: " << fr.fixtureId << "   状态: " << fr.status << "\n";
        out << "上传批次: ";
        for (size_t i = 0; i < fr.batches.size(); ++i) {
            if (i) out << ", ";
            out << fr.batches[i];
        }
        out << "\n读数总数: " << fr.totalReadings
            << "   有效: " << fr.accepted
            << "   剔除误点: " << fr.rejected << "\n";

        if (fr.poseValid) {
            out << "\n[校准后的测头位姿] (读数归一化坐标 -> 标准件坐标)\n";
            out << "  位置 (mm): X=" << fnum(fr.pose.position.x, 4)
                << "  Y=" << fnum(fr.pose.position.y, 4)
                << "  Z=" << fnum(fr.pose.position.z, 4) << "\n";
            Vec3 rv = matrixToRotationVector(fr.pose.rotation) * RAD2DEG;
            out << "  朝向 (旋转向量, 度): rx=" << fnum(rv.x, 5)
                << "  ry=" << fnum(rv.y, 5) << "  rz=" << fnum(rv.z, 5) << "\n";
            Vec3 eu = matrixToEulerXYZDeg(fr.pose.rotation);
            out << "  欧拉角 (intrinsic XYZ, 度): " << fnum(eu.x, 4) << ", "
                << fnum(eu.y, 4) << ", " << fnum(eu.z, 4) << "\n";
            out << "  旋转矩阵 (行优先):\n";
            for (int i = 0; i < 3; ++i) {
                out << "    [";
                for (int j = 0; j < 3; ++j)
                    out << std::setw(14) << fnum(fr.pose.rotation.m[i][j], 8)
                        << (j == 2 ? "]\n" : " ");
            }
            out << "  残差稳健 sigma = " << fnum(fr.sigma, 5)
                << " mm, 几何秩 " << fr.rank << "/6, 自由度 " << fr.dof << "\n";
        } else {
            out << "\n[校准失败] 有效几何不足, 保留输入初始位姿。\n";
        }

        out << "\n[各基准面有效点与偏差] (偏差=校准后点到给定基准面的有符号距离)\n";
        for (const PlaneReport& p : fr.planes) {
            out << "  面 " << p.id << (p.name.empty() ? "" : (" (" + p.name + ")"))
                << ": 总 " << p.total << " / 有效 " << p.valid
                << " (" << fnum(p.validFraction * 100.0, 1) << "%)"
                << " / 剔除 " << p.rejected << "\n";
            if (p.valid > 0) {
                out << "      偏差 mm: 均值 " << fnum(p.meanDev, 5)
                    << "  RMS " << fnum(p.rmsDev, 5)
                    << "  最大绝对 " << fnum(p.maxAbsDev, 5)
                    << "  稳健sigma " << fnum(p.robustSigma, 5)
                    << "  面内展开RMS " << fnum(p.spread, 1) << "\n";
            }
        }

        out << "\n[95% 不确定范围] (Student-t, 双向半宽)\n";
        for (const DirResult& d : fr.directions) {
            out << "  " << std::left << std::setw(16) << d.name
                << (d.kind == "position" ? " 位置" : " 转角")
                << " 轴(" << fnum(d.axis.x, 3) << "," << fnum(d.axis.y, 3)
                << "," << fnum(d.axis.z, 3) << "): ";
            if (d.determinable) {
                if (d.kind == "position") {
                    out << "±" << fnum(d.halfRange, 5) << " mm"
                        << "  [中心 " << fnum(d.center, 4) << "]\n";
                } else {
                    out << "±" << fnum(d.halfRange, 5) << " 度\n";
                }
            } else {
                out << "无法确定 (无界)  -- " << d.reason << "\n";
            }
        }
        if (!fr.undetermined.empty()) {
            out << "\n[明确无法确定的运动方向]\n";
            for (const auto& u : fr.undetermined)
                out << "  - " << u.description << "\n";
        }
        if (!fr.warnings.empty()) {
            out << "\n[提示]\n";
            for (const auto& w : fr.warnings) out << "  ! " << w << "\n";
        }
    }

    if (!result.parseWarnings.empty()) {
        out << "\n[读数解析警告]\n";
        for (const auto& w : result.parseWarnings) out << "  ! " << w << "\n";
    }
    out << "============================================================\n";
    return out.str();
}

}  // namespace pcal
