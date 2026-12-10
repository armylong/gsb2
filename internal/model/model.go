// Package model 定义称量批次工具的核心领域类型与磁盘上的不可变封存清单结构。
//
// 一致性模型:
//   - Reading 是只追加、永不修改的称量记录(普通读数或复测)。
//   - 一次封存(Seal)产出一个不可变的 Manifest(版号快照), 其中 Header/Details/Summary
//     来自同一份结构、同一个 Version, 导出只是把它序列化出去。
//   - 批次经历 collecting(初始收集) -> sealed(封存) -> rework(返工) -> sealed(再封存)。
//     每次封存对应一个单调递增的版号; 同一封存请求重试(同 seal key 或崩溃后恢复)
//     复用原版号, 不会额外递增。
package model

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"time"
)

const ExportFormat = "weighbatch-export/1"

// ReadingKind 称量记录类型。
type ReadingKind string

const (
	// KindNormal 普通读数(初始收集或整理旧数据导入)。
	KindNormal ReadingKind = "normal"
	// KindRetest 复测记录(返工期间对样品重新称重)。
	KindRetest ReadingKind = "retest"
)

// BatchStatus 批次状态。
type BatchStatus string

const (
	// StatusCollecting 初始收集中, 可以追加普通读数。
	StatusCollecting BatchStatus = "collecting"
	// StatusSealed 当前收集轮次已封存, 最新版号可读; 追加读数前必须先返工。
	StatusSealed BatchStatus = "sealed"
	// StatusRework 返工中, 可以追加复测记录(也允许继续补录普通读数)。
	StatusRework BatchStatus = "rework"
)

// Reading 一条称量记录。字段一旦写入 WAL 即不可变。
type Reading struct {
	ID         string      `json:"id"`         // 全局唯一称量 ID, 例如 R-00000123
	Seq        int64       `json:"seq"`        // 批次内单调序号(按追加顺序, 从 1 开始)
	BatchID    string      `json:"batch_id"`   // 所属批次编号
	SampleID   string      `json:"sample_id"`  // 样品编号
	Value      float64     `json:"value"`      // 称量值
	Unit       string      `json:"unit"`       // 单位, 例如 g / mg
	Kind       ReadingKind `json:"kind"`       // normal / retest
	Generation int         `json:"generation"` // 收集轮次: 0=初始, >=1=返工轮次
	CycleID    string      `json:"cycle_id"`   // 返工周期 ID, 例如 RW-1; 初始轮为空
	Operator   string      `json:"operator"`   // 称量人
	Note       string      `json:"note,omitempty"`
	TakenAt    time.Time   `json:"taken_at"`   // 业务称量时间
	CreatedAt  time.Time   `json:"created_at"` // 入库时间
}

// Batch 批次聚合根(状态由 WAL 事件重放得到)。
type Batch struct {
	ID            string      `json:"id"`
	Name          string      `json:"name"`
	Unit          string      `json:"unit"` // 批次默认单位
	CreatedAt     time.Time   `json:"created_at"`
	Generation    int         `json:"generation"` // 当前收集轮次
	Status        BatchStatus `json:"status"`
	CycleID       string      `json:"cycle_id,omitempty"`
	ReworkFromVer int         `json:"rework_from_version,omitempty"` // 当前返工基于的版号
	ReworkReason  string      `json:"rework_reason,omitempty"`
}

// Attribution 一条称量在某个版号清单中的归属说明。
type Attribution struct {
	ReadingID     string      `json:"reading_id"`
	Seq           int64       `json:"seq"`
	SampleID      string      `json:"sample_id"`
	Value         float64     `json:"value"`
	Unit          string      `json:"unit"`
	Kind          ReadingKind `json:"kind"`
	Generation    int         `json:"generation"`
	CycleID       string      `json:"cycle_id,omitempty"`
	Operator      string      `json:"operator"`
	TakenAt       time.Time   `json:"taken_at"`
	OriginVersion int         `json:"origin_version,omitempty"` // 该称量首次作为有效结果进入的版号; 0 表示尚未封存
	Description   string      `json:"description"`              // 人类可读归属, 例如 "返工复测 RW-1, 替代 V1 的 R-000007"
}

// VersionItem 封存清单明细中的一行: 同一样品在该版号里恰好一行。
type VersionItem struct {
	SampleID string  `json:"sample_id"`
	Value    float64 `json:"value"`
	Unit     string  `json:"unit"`
	// Effective 本版采用的有效称量及其归属。
	Effective Attribution `json:"effective"`
	// Chain 该样品的全部称量链(按序号), 最后一条即 Effective。
	Chain []Attribution `json:"chain"`
}

// UnitStats 按单位汇总的有效称量统计。
type UnitStats struct {
	Unit  string  `json:"unit"`
	Count int     `json:"count"`
	Sum   float64 `json:"sum"`
	Min   float64 `json:"min"`
	Max   float64 `json:"max"`
	Avg   float64 `json:"avg"`
}

// Summary 封存清单汇总, 与 Header/Details 同属一个版号。
type Summary struct {
	BatchID            string      `json:"batch_id"`
	Version            int         `json:"version"`
	SealedAt           time.Time   `json:"sealed_at"`
	SampleCount        int         `json:"sample_count"`  // 明细行数(去重样品数)
	ReadingCount       int         `json:"reading_count"` // 快照内全部称量条数(含被替代的复测)
	NormalCount        int         `json:"normal_count"`
	RetestCount        int         `json:"retest_count"`
	ReworkReadingCount int         `json:"rework_reading_count"` // 返工轮次产生的称量数
	Units              []UnitStats `json:"units"`
}

// VersionHeader 封存清单头部。
type VersionHeader struct {
	Format        string    `json:"format"`
	BatchID       string    `json:"batch_id"`
	BatchName     string    `json:"batch_name"`
	Version       int       `json:"version"`
	Label         string    `json:"label"` // V0001 形式
	Generation    int       `json:"generation"`
	PrevVersion   int       `json:"prev_version,omitempty"`
	SealKey       string    `json:"seal_key"`
	SealedAt      time.Time `json:"sealed_at"`
	Status        string    `json:"status"`
	ItemCount     int       `json:"item_count"`
	ReadingCount  int       `json:"reading_count"`
	DetailSHA256  string    `json:"detail_sha256"` // 对 canonical(Details) 的摘要
	SummarySHA256 string    `json:"summary_sha256"`
	Generator     string    `json:"generator"`
}

// WeighingRow 称量归属台账的一行: 每条原始称量都在这里, 并标注它在各版中的角色。
type WeighingRow struct {
	Reading
	// AdoptedInVersion 该读数被哪个版号采用为样品有效结果; 0 表示截至该快照尚未被封存采用。
	AdoptedInVersion int `json:"adopted_in_version"`
	// Role: effective(本版有效) / adopted-old(被旧版采用、本版仍沿用) /
	// superseded(同一轮被更新的复测替代) / pending(当前未封存轮次)。
	Role        string `json:"role"`
	Attribution string `json:"attribution"`
}

// Manifest 一个版号的完整不可变封存清单(头部 + 明细 + 汇总 + 归属台账)。
// 磁盘文件 batches/<batch>/versions/v<N>.json 即该结构的 JSON 序列化。
type Manifest struct {
	Header    VersionHeader `json:"header"`
	Details   []VersionItem `json:"details"`
	Summary   Summary       `json:"summary"`
	Weighings []WeighingRow `json:"weighings"`
}

// LabelOf 返回版号的固定宽度标签, 例如 1 -> V0001, 12345 -> V12345。
func LabelOf(version int) string {
	return fmt.Sprintf("V%04d", version)
}

// CanonicalJSON 以确定性方式序列化(via 结构体字段顺序 + 不转义 HTML),
// 用于摘要计算。切片调用方需保证顺序稳定。
func CanonicalJSON(v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return b, nil
}

// SHA256Hex 返回字节的十六进制 SHA-256。
func SHA256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// SortUnitStats 按单位名排序, 保证汇总输出与摘要稳定。
func SortUnitStats(us []UnitStats) {
	sort.Slice(us, func(i, j int) bool { return us[i].Unit < us[j].Unit })
}
