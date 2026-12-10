// Package exportx 把某个已封存版号的不可变 Manifest 导出为 JSON 清单、CSV 明细/台账
// 或分文件 bundle, 并提供导出物一致性校验。
//
// 核心保证: 一次导出的 Header / Details / Summary 全部来自同一个 Manifest,
// 因而 batch_id 与 version 必然一致; 校验器会重新计算摘要并交叉核对版号。
// 导出过程只读取不可变清单, 与线上持续写入完全隔离。
package exportx

import (
	"bytes"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"weighbatch/internal/model"
)

// Bundle 是单文件导出格式, 包含头部、明细、汇总与全部称量归属台账。
type Bundle struct {
	Format    string              `json:"format"`
	Header    model.VersionHeader `json:"header"`
	Details   []model.VersionItem `json:"details"`
	Summary   model.Summary       `json:"summary"`
	Weighings []model.WeighingRow `json:"weighings"`
	Integrity Integrity           `json:"integrity"`
}

// Integrity 记录可重算的分区摘要。
type Integrity struct {
	DetailSHA256  string `json:"detail_sha256"`
	SummarySHA256 string `json:"summary_sha256"`
}

// NewBundle 从清单构造导出包。
func NewBundle(m *model.Manifest) *Bundle {
	return &Bundle{
		Format:    model.ExportFormat,
		Header:    m.Header,
		Details:   m.Details,
		Summary:   m.Summary,
		Weighings: m.Weighings,
		Integrity: Integrity{
			DetailSHA256:  m.Header.DetailSHA256,
			SummarySHA256: m.Header.SummarySHA256,
		},
	}
}

// WriteJSON 把导出包以缩进 JSON 写入 w。
func WriteJSON(m *model.Manifest, w io.Writer) error {
	b := NewBundle(m)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(b)
}

// WriteManifestJSON 把原始 Manifest 写入 w(供 bundle 目录的 manifest.json)。
func WriteManifestJSON(m *model.Manifest, w io.Writer) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(m)
}

// WriteDetailsCSV 导出"每样品一行"的清单明细(含有效称量归属与完整称量链)。
func WriteDetailsCSV(m *model.Manifest, w io.Writer) error {
	cw := csv.NewWriter(w)
	header := []string{
		"batch_id", "version", "version_label", "sample_id", "value", "unit",
		"effective_reading_id", "effective_kind", "generation", "cycle_id",
		"operator", "taken_at", "attribution", "chain_reading_ids",
	}
	if err := cw.Write(header); err != nil {
		return err
	}
	for _, it := range m.Details {
		chainIDs := make([]string, 0, len(it.Chain))
		for _, a := range it.Chain {
			chainIDs = append(chainIDs, a.ReadingID)
		}
		row := []string{
			m.Header.BatchID,
			strconv.Itoa(m.Header.Version),
			m.Header.Label,
			it.SampleID,
			formatFloat(it.Value),
			it.Unit,
			it.Effective.ReadingID,
			string(it.Effective.Kind),
			strconv.Itoa(it.Effective.Generation),
			it.Effective.CycleID,
			it.Effective.Operator,
			it.Effective.TakenAt.Format(time.RFC3339Nano),
			it.Effective.Description,
			joinStrings(chainIDs, "|"),
		}
		if err := cw.Write(row); err != nil {
			return err
		}
	}
	cw.Flush()
	return cw.Error()
}

// WriteLedgerCSV 导出每条原始称量的归属台账。
func WriteLedgerCSV(m *model.Manifest, w io.Writer) error {
	cw := csv.NewWriter(w)
	header := []string{
		"batch_id", "version", "reading_id", "seq", "sample_id", "value", "unit",
		"kind", "generation", "cycle_id", "operator", "taken_at",
		"adopted_in_version", "role", "attribution",
	}
	if err := cw.Write(header); err != nil {
		return err
	}
	for _, r := range m.Weighings {
		row := []string{
			m.Header.BatchID,
			strconv.Itoa(m.Header.Version),
			r.ID,
			strconv.FormatInt(r.Seq, 10),
			r.SampleID,
			formatFloat(r.Value),
			r.Unit,
			string(r.Kind),
			strconv.Itoa(r.Generation),
			r.CycleID,
			r.Operator,
			r.TakenAt.Format(time.RFC3339Nano),
			strconv.Itoa(r.AdoptedInVersion),
			r.Role,
			r.Attribution,
		}
		if err := cw.Write(row); err != nil {
			return err
		}
	}
	cw.Flush()
	return cw.Error()
}

// WriteBundleDir 把一份版号导出为目录:
// header.json / details.json / summary.json / details.csv / weighings.csv /
// bundle.json(单文件全包) / SHA256SUMS。所有文件都带同一版号。
func WriteBundleDir(dir string, m *model.Manifest) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	files := map[string][]byte{}
	mustJSON := func(v any) ([]byte, error) {
		return json.MarshalIndent(v, "", "  ")
	}
	var err error
	if files["header.json"], err = mustJSON(m.Header); err != nil {
		return err
	}
	if files["details.json"], err = mustJSON(m.Details); err != nil {
		return err
	}
	if files["summary.json"], err = mustJSON(m.Summary); err != nil {
		return err
	}
	var csvBuf bytes.Buffer
	if err := WriteDetailsCSV(m, &csvBuf); err != nil {
		return err
	}
	files["details.csv"] = csvBuf.Bytes()
	csvBuf.Reset()
	if err := WriteLedgerCSV(m, &csvBuf); err != nil {
		return err
	}
	files["weighings.csv"] = csvBuf.Bytes()
	var bundleBuf bytes.Buffer
	if err := WriteJSON(m, &bundleBuf); err != nil {
		return err
	}
	files["bundle.json"] = bundleBuf.Bytes()

	var sums bytes.Buffer
	for _, name := range []string{"header.json", "details.json", "summary.json", "details.csv", "weighings.csv", "bundle.json"} {
		raw := files[name]
		if err := os.WriteFile(filepath.Join(dir, name), raw, 0o644); err != nil {
			return err
		}
		sum := sha256.Sum256(raw)
		fmt.Fprintf(&sums, "%s  %s\n", hex.EncodeToString(sum[:]), name)
	}
	return os.WriteFile(filepath.Join(dir, "SHA256SUMS"), sums.Bytes(), 0o644)
}

// VerifyResult 是导出物校验结果。
type VerifyResult struct {
	OK             bool     `json:"ok"`
	BatchID        string   `json:"batch_id"`
	Version        int      `json:"version"`
	HeaderVersion  int      `json:"header_version"`
	DetailVersion  int      `json:"detail_version"` // 明细每行携带的版号(通过 Header 间接核对)
	SummaryVersion int      `json:"summary_version"`
	ItemCount      int      `json:"item_count"`
	DetailHashOK   bool     `json:"detail_hash_ok"`
	SummaryHashOK  bool     `json:"summary_hash_ok"`
	Errors         []string `json:"errors"`
}

// VerifyBundle 读取单文件 JSON 导出并核对:
// 头部/汇总版号一致、明细行数与计数一致、分区摘要可重算且匹配。
func VerifyBundle(r io.Reader) (*VerifyResult, error) {
	raw, err := io.ReadAll(r)
	if err != nil {
		return nil, err
	}
	var b Bundle
	if err := json.Unmarshal(raw, &b); err != nil {
		return nil, fmt.Errorf("exportx: 导出 JSON 解析失败: %w", err)
	}
	res := &VerifyResult{
		OK:             true,
		BatchID:        b.Header.BatchID,
		Version:        b.Header.Version,
		HeaderVersion:  b.Header.Version,
		SummaryVersion: b.Summary.Version,
		ItemCount:      len(b.Details),
	}
	addErr := func(format string, args ...any) {
		res.OK = false
		res.Errors = append(res.Errors, fmt.Sprintf(format, args...))
	}
	if b.Summary.BatchID != b.Header.BatchID {
		addErr("头部批次 %q 与汇总批次 %q 不一致", b.Header.BatchID, b.Summary.BatchID)
	}
	if b.Summary.Version != b.Header.Version {
		addErr("头部版号 %d 与汇总版号 %d 不一致(串版)", b.Header.Version, b.Summary.Version)
	}
	if b.Header.ItemCount != len(b.Details) {
		addErr("头部 item_count=%d 但明细 %d 行", b.Header.ItemCount, len(b.Details))
	}
	if b.Summary.SampleCount != len(b.Details) {
		addErr("汇总 sample_count=%d 但明细 %d 行", b.Summary.SampleCount, len(b.Details))
	}
	seen := map[string]bool{}
	for _, it := range b.Details {
		if seen[it.SampleID] {
			addErr("样品 %s 在明细中重复出现", it.SampleID)
		}
		seen[it.SampleID] = true
		if it.Effective.ReadingID == "" {
			addErr("样品 %s 缺少有效称量归属", it.SampleID)
		}
	}
	detailsBytes, _ := json.Marshal(b.Details)
	if got := model.SHA256Hex(detailsBytes); got != b.Header.DetailSHA256 {
		res.DetailHashOK = false
		addErr("明细摘要不匹配: 重算 %s != 头部 %s", got, b.Header.DetailSHA256)
	} else {
		res.DetailHashOK = true
	}
	summaryBytes, _ := json.Marshal(b.Summary)
	if got := model.SHA256Hex(summaryBytes); got != b.Header.SummarySHA256 {
		res.SummaryHashOK = false
		addErr("汇总摘要不匹配: 重算 %s != 头部 %s", got, b.Header.SummarySHA256)
	} else {
		res.SummaryHashOK = true
	}
	return res, nil
}

func formatFloat(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}

func joinStrings(ss []string, sep string) string {
	out := ""
	for i, s := range ss {
		if i > 0 {
			out += sep
		}
		out += s
	}
	return out
}
