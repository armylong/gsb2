// lathebatch —— 本地车床测量批次库（C++20，无第三方依赖）
//
// 核心不变量：一次批次签收（Signoff）永远绑定且只绑定一个不可变的测量版本
// （MeasurementVersion）。报告里看到的尺寸、检验结论、来源全部取自该绑定，
// 不会与同零件的其他（更新或更旧）测量版本拼接。
//
// 持久化层是 WAL + 不可变压缩段 + 原子清单 + MVCC 快照钉住：
//   * 业务签收号是幂等键，崩溃后重提同一签收号只返回原记录；
//   * 后台压缩重写旧段时，持有快照的读者仍可读取旧文件集；
//   * 报告/窗口报告生成后作为不可变记录落盘，压缩与重开都不改变其内容。
#pragma once

#include <cstdint>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace lathebatch {

// 一条尺寸读数（测量包内的一个尺寸项）。
// 公差带按 [nominal + tol_lower, nominal + tol_upper] 解释，偏差单位与 value 相同（mm）。
struct Dimension {
  std::string name;        // 尺寸名，如 "outer_diameter"
  double value = 0.0;      // 实测值
  double nominal = 0.0;    // 公称尺寸
  double tol_upper = 0.0;  // 上偏差（如 +0.02）
  double tol_lower = 0.0;  // 下偏差（如 -0.01，通常为负）
};

// 该尺寸是否落在公差带内（边界算合格）。
bool within_tolerance(const Dimension& d);

// 检验结论。
enum class Conclusion : uint8_t {
  Pass = 0,  // 合格：全部尺寸在公差带内
  Fail = 1,  // 不合格：至少一个尺寸超差
};
const char* conclusion_name(Conclusion c);
Conclusion conclusion_from_name(const std::string& s);

// 一个测量版本 = 来自某个临时工位的一份测量包，内容不可变。
// 同一 version_id 重复传入视为同一份包（内容必须一致，否则报 Conflict）。
struct MeasurementVersion {
  std::string version_id;    // 测量包/版本号（工位生成，全局唯一）
  std::string part_id;       // 零件号
  std::string source;        // 来源：临时工位/测量设备标识，如 "STATION-TEMP-03"
  std::string group_id;      // 上传该包的检验组（可空）
  int64_t captured_at_ms = 0;// 测量时刻（Unix 毫秒，0 表示未知）
  std::vector<Dimension> dims;
};

// 批次签收请求。signoff_no 是业务签收号，也是幂等键。
struct SignoffRequest {
  std::string signoff_no;    // 业务签收号（同一号重复提交只生效一次）
  std::string part_id;       // 必须与所绑版本的零件一致
  std::string version_id;   // 绑定的测量版本（必须已入库）
  std::string group_id;      // 签收检验组，如 "G1" / "G2"
  std::string signer;        // 签收检验员（可空）
  int64_t signed_at_ms = 0;  // 签收时刻；0 表示由库分配当前时间
};

// 一次签收的完整视图：签收元数据 + 它所绑定版本的尺寸快照 + 结论 + 来源。
struct Signoff {
  std::string signoff_no;
  std::string part_id;
  std::string version_id;
  std::string group_id;
  std::string signer;
  int64_t signed_at_ms = 0;
  uint64_t commit_seq = 0;        // 提交序号（快照时点）
  Conclusion conclusion = Conclusion::Fail;
  std::string fingerprint;        // 绑定版本内容的 64 位指纹（16 进制）
  std::string source;              // 来自绑定版本
  std::vector<Dimension> dims;     // 来自绑定版本的尺寸（逐字拷贝）
};

// 单次签收对应的报告（自包含：尺寸/结论/来源都在里面）。
struct Report {
  std::string report_id;          // 等于 "R:" + signoff_no
  std::string signoff_no;
  std::string part_id;
  std::string version_id;
  std::string fingerprint;
  std::string source;
  std::string group_id;
  std::string signer;
  int64_t signed_at_ms = 0;
  uint64_t commit_seq = 0;
  Conclusion conclusion = Conclusion::Fail;
  std::vector<Dimension> dims;
  bool verified = false;         // 重新核算指纹/结论后为 true
};

// 窗口报告中的一条：与 Report 同构的自包含条目。
struct WindowEntry {
  std::string signoff_no;
  std::string part_id;
  std::string version_id;
  std::string fingerprint;
  std::string source;
  std::string group_id;
  int64_t signed_at_ms = 0;
  uint64_t commit_seq = 0;
  Conclusion conclusion = Conclusion::Fail;
  std::vector<Dimension> dims;
};

// 按提交序号区间/时间区间生成的窗口报告；生成即冻结，可落盘为不可变记录。
struct WindowReport {
  std::string window_id;
  uint64_t snapshot_seq = 0;          // 生成时的一致性快照序号
  int64_t from_ms = 0;                // 时间窗下界（含，0 不限）
  int64_t to_ms = (std::numeric_limits<int64_t>::max)();          // 时间窗上界（含，不限）
  int64_t generated_at_ms = 0;
  std::vector<WindowEntry> entries;
  uint64_t pass_count = 0;
  uint64_t fail_count = 0;
  std::string content_hash;           // 全部条目的规范哈希
};

// 一致性快照：读视图固定在 seq；同时钉住当时的段文件集，
// 后台压缩删除旧文件不会影响通过该快照进行的历史读取。
class Snapshot {
 public:
  Snapshot() = default;
  ~Snapshot();
  Snapshot(const Snapshot&) = default;
  Snapshot& operator=(const Snapshot&) = default;
  Snapshot(Snapshot&&) noexcept = default;
  Snapshot& operator=(Snapshot&&) noexcept = default;

  uint64_t seq() const { return seq_; }
  bool valid() const { return pin_ != nullptr; }

  // 通过该快照读取一个测量版本（优先读快照钉住的旧段）。
  std::optional<MeasurementVersion> read_version(const std::string& version_id) const;
  // 通过该快照读取某次签收的完整对应关系。
  std::optional<Signoff> read_signoff(const std::string& signoff_no) const;

 private:
  friend class Store;
  uint64_t seq_ = 0;
  // 实际持有 detail::SnapshotPin（段文件集 + 快照计数 + 引擎回指），类型擦除。
  std::shared_ptr<void> pin_;
};

struct Options {
  std::string dir;                 // 库目录（不存在会创建）
  bool create_if_missing = true;
  // 内存表达到该记录数后触发落段（0 = 仅在显式 compact 时落段）。
  size_t memtable_max_records = 4096;
  // 每次提交是否 fsync WAL（崩溃安全测试要求 true）。
  bool fsync_wal = true;
  // 段块解压/压缩目标的未压缩字节数。
  uint32_t block_target_bytes = 48u * 1024u;
};

struct StoreStats {
  uint64_t last_seq = 0;
  uint64_t version_count = 0;
  uint64_t signoff_count = 0;
  uint64_t report_count = 0;
  uint64_t window_count = 0;
  uint64_t segment_count = 0;
  uint64_t wal_bytes = 0;
  uint64_t segment_bytes = 0;
  uint64_t live_snapshots = 0;
  size_t mem_records = 0;
};

struct VerifyResult {
  bool ok = false;
  uint64_t versions = 0;
  uint64_t signoffs = 0;
  uint64_t reports = 0;
  uint64_t windows = 0;
  std::vector<std::string> errors;
};

// 业务/存储错误。code 见 ErrorCode。
enum class ErrorCode {
  Io = 1,
  Corruption = 2,
  NotFound = 3,
  Conflict = 4,      // 同一业务号绑定了不同内容
  Locked = 5,        // 另一个进程正打开该库
  InvalidArgument = 6,
};

class StoreError : public std::runtime_error {
 public:
  StoreError(ErrorCode code, std::string message);
  ErrorCode code() const noexcept { return code_; }

 private:
  ErrorCode code_;
};

// 本地批次库。线程安全：多线程可并发调用；提交串行化，读路径使用快照/共享锁。
class Store {
 public:
  static std::unique_ptr<Store> open(const Options& options);
  static std::unique_ptr<Store> open(const std::string& dir);
  ~Store();

  Store(const Store&) = delete;
  Store& operator=(const Store&) = delete;

  // ---- 要求 1：传入测量版本并签收，按签收号输出对应尺寸/结论/来源 ----
  // 幂等：version_id 已存在且内容相同则直接返回；内容不同抛 Conflict。
  void ingest_version(const MeasurementVersion& version);
  // 一个事务批量写入多个版本（一次 WAL 帧、一次 fsync）。
  void ingest_versions(const std::vector<MeasurementVersion>& versions);

  // 幂等签收：signoff_no 已存在时，绑定一致则返回原签收（同一 commit_seq）；
  // 同一签收号绑定不同零件/版本时抛 Conflict，绝不覆盖、不新建。
  Signoff signoff(const SignoffRequest& request);
  // 批量签收（单事务）；任一业务号冲突会整体失败（事务原子性）。
  std::vector<Signoff> signoff_batch(const std::vector<SignoffRequest>& requests);

  std::optional<MeasurementVersion> get_version(const std::string& version_id) const;
  std::optional<Signoff> get_signoff(const std::string& signoff_no) const;
  // 某零件最近一次签收（按提交序号最大）；无签收返回 nullopt。
  std::optional<Signoff> latest_signoff(const std::string& part_id) const;
  std::vector<Signoff> signoffs_for_part(const std::string& part_id) const;

  // 生成某次签收对应的报告并持久化为不可变记录（重复调用返回同一份）。
  Report create_report(const std::string& signoff_no);
  // 读取已持久化的报告；没有则按当前一致数据即时构建（不写盘）。
  Report load_or_build_report(const std::string& signoff_no) const;
  std::optional<Report> get_report_record(const std::string& signoff_no) const;

  // ---- 要求 2/3：一致性快照与窗口报告 ----
  Snapshot snapshot() const;
  WindowReport build_window(const std::string& window_id, const Snapshot& snap,
                            int64_t from_ms = 0,
                            int64_t to_ms = (std::numeric_limits<int64_t>::max)()) const;
  WindowReport build_window_now(const std::string& window_id,
                                int64_t from_ms = 0,
                                int64_t to_ms = INT64_MAX) const;
  // 把窗口报告作为不可变记录落盘（window_id 幂等）。
  WindowReport persist_window(const WindowReport& report);
  std::optional<WindowReport> get_window(const std::string& window_id) const;

  // ---- 要求 3/4：压缩与维护 ----
  // 把内存表落段并把所有旧段合并压缩为一个新段，原子切换清单，截断 WAL。
  // 与并发写入可同时进行（提交在提交锁上串行，读者不受阻）。
  void compact();
  // 达到 memtable 阈值时自动落段（compact 合并由显式调用/后台策略触发）。
  void flush();
  void sync();  // 强制 fsync WAL 与清单目录
  StoreStats stats() const;
  VerifyResult verify_integrity() const;

  const std::string& dir() const;

  // 内部实现类型，完整定义在 src/engine_internal.h（不随公共头安装）。
  class Impl;

 private:
  explicit Store(std::unique_ptr<Impl> impl);
  std::unique_ptr<Impl> impl_;
};

// 生成确定性的示例数据集（供 CLI demo / 测试复用）。
struct DemoDataset {
  std::vector<MeasurementVersion> versions;
  std::vector<SignoffRequest> requests;
};
// 生成 parts 个零件、每零件 versions_per_part 个版本、每版本 dims_per_version 条读数；
// 读数由种子确定性生成，version_index % fail_every == 0 的版本含超差尺寸。
DemoDataset make_demo_dataset(uint64_t seed, uint32_t parts,
                              uint32_t versions_per_part, uint32_t dims_per_version,
                              uint32_t fail_every = 97);

// 把 Report / WindowReport / Signoff / Version 序列化为 JSON（CLI 与证据文件用）。
std::string to_json(const Dimension& d);
std::string to_json(const MeasurementVersion& v);
std::string to_json(const Signoff& s);
std::string to_json(const Report& r);
std::string to_json(const WindowReport& w);
std::string to_json(const StoreStats& s);

}  // namespace lathebatch
