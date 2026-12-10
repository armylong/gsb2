// Package httpsrv 提供本地只读/操作 HTTP 看板与导出下载, 供浏览器核对批次、
// 预览固定窗口与按版号导出。所有数据仍来自同一个 store, 导出直接序列化
// 不可变 Manifest, 与后台写入隔离。
package httpsrv

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"weighbatch/internal/exportx"
	"weighbatch/internal/model"
	"weighbatch/internal/store"
)

// Server 包装 store 与 HTTP 路由。
type Server struct {
	store *store.Store
	mux   *http.ServeMux
}

// New 创建服务器并注册路由。
func New(st *store.Store) *Server {
	s := &Server{store: st, mux: http.NewServeMux()}
	s.routes()
	return s
}

// Handler 返回根 handler。
func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /", s.handleIndex)
	s.mux.HandleFunc("GET /api/overview", s.handleOverview)
	s.mux.HandleFunc("POST /api/batches", s.handleCreateBatch)
	s.mux.HandleFunc("GET /api/batches/{id}", s.handleBatch)
	s.mux.HandleFunc("GET /api/batches/{id}/preview", s.handlePreview)
	s.mux.HandleFunc("GET /api/batches/{id}/versions", s.handleVersions)
	s.mux.HandleFunc("POST /api/batches/{id}/readings", s.handleAddReading)
	s.mux.HandleFunc("POST /api/batches/{id}/rework", s.handleRework)
	s.mux.HandleFunc("POST /api/batches/{id}/seal", s.handleSeal)
	s.mux.HandleFunc("GET /api/batches/{id}/export", s.handleExport)
	s.mux.HandleFunc("GET /api/verify", s.handleVerify)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, err error) {
	writeJSON(w, code, map[string]any{"ok": false, "error": err.Error()})
}

func decodeBody(w http.ResponseWriter, r *http.Request, v any) bool {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	if err := dec.Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, fmt.Errorf("请求体 JSON 解析失败: %w", err))
		return false
	}
	return true
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(indexHTML))
}

type batchSummary struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Status       string `json:"status"`
	Generation   int    `json:"generation"`
	ReadingCount int    `json:"reading_count"`
	LatestVer    int    `json:"latest_version"`
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	batches := s.store.ListBatches()
	counts := s.store.BatchReadingCounts()
	out := make([]batchSummary, 0, len(batches))
	for _, b := range batches {
		latest, _ := s.store.LatestVersion(b.ID)
		out = append(out, batchSummary{
			ID: b.ID, Name: b.Name, Status: string(b.Status), Generation: b.Generation,
			ReadingCount: counts[b.ID], LatestVer: latest,
		})
	}
	writeJSON(w, 200, map[string]any{
		"ok": true, "batches": out,
		"totals": map[string]int{
			"batches":  s.store.CountBatches(),
			"readings": s.store.CountReadings(),
			"versions": s.store.CountVersions(),
		},
		"recovery": s.store.Recovery,
	})
}

func (s *Server) handleCreateBatch(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Unit string `json:"unit"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	b, created, err := s.store.CreateBatch(store.CreateBatchInput{ID: in.ID, Name: in.Name, Unit: in.Unit})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "created": created, "batch": b})
}

func (s *Server) handleBatch(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	b, err := s.store.GetBatch(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, err)
		return
	}
	vs, _ := s.store.Versions(id)
	_, total, _ := s.store.PreviewReadings(id, 1, 0)
	writeJSON(w, 200, map[string]any{"ok": true, "batch": b, "versions": vs, "reading_count": total, "pending": s.store.PendingSeals()})
}

func (s *Server) handlePreview(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	limit := 200
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			limit = n
		}
	}
	offset := 0
	if v := r.URL.Query().Get("offset"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			offset = n
		}
	}
	rows, total, err := s.store.PreviewReadings(id, limit, offset)
	if err != nil {
		writeErr(w, http.StatusNotFound, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "batch_id": id, "limit": limit, "offset": offset, "total": total, "rows": rows})
}

func (s *Server) handleVersions(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	vs, err := s.store.Versions(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "batch_id": id, "versions": vs})
}

func (s *Server) handleAddReading(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in struct {
		SampleID string  `json:"sample_id"`
		Value    float64 `json:"value"`
		Unit     string  `json:"unit"`
		Kind     string  `json:"kind"`
		Operator string  `json:"operator"`
		Note     string  `json:"note"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	kind := modelKind(in.Kind)
	rec, err := s.store.AddReading(store.AddReadingInput{
		BatchID: id,
		ReadingInput: store.ReadingInput{
			SampleID: in.SampleID, Value: in.Value, Unit: in.Unit,
			Kind: kind, Operator: in.Operator, Note: in.Note,
		},
	})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "reading": rec})
}

func modelKind(k string) model.ReadingKind {
	if strings.EqualFold(k, "retest") || k == "复测" {
		return model.KindRetest
	}
	return model.KindNormal
}

func (s *Server) handleRework(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in struct {
		FromVersion int    `json:"from_version"`
		CycleID     string `json:"cycle_id"`
		Reason      string `json:"reason"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	b, err := s.store.StartRework(id, store.ReworkInput{FromVersion: in.FromVersion, CycleID: in.CycleID, Reason: in.Reason})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "batch": b})
}

func (s *Server) handleSeal(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in struct {
		Key string `json:"key"`
	}
	// 允许空 body。
	_ = json.NewDecoder(r.Body).Decode(&in)
	res, err := s.store.SealBatch(id, in.Key)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "reused": res.Reused, "reason": res.Reason, "manifest": res.Manifest})
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	version := 0
	if v := r.URL.Query().Get("version"); v == "" || v == "latest" {
		n, err := s.store.LatestVersion(id)
		if err != nil {
			writeErr(w, http.StatusNotFound, err)
			return
		}
		version = n
	} else {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			writeErr(w, http.StatusBadRequest, fmt.Errorf("version 参数非法: %q", v))
			return
		}
		version = n
	}
	m, err := s.store.Manifest(id, version)
	if err != nil {
		writeErr(w, http.StatusNotFound, err)
		return
	}
	format := r.URL.Query().Get("format")
	if format == "" {
		format = "json"
	}
	base := fmt.Sprintf("%s-%s", id, m.Header.Label)
	switch format {
	case "json":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="`+base+`.json"`)
		w.WriteHeader(200)
		_ = exportx.WriteJSON(m, w)
	case "csv":
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="`+base+`-details.csv"`)
		w.WriteHeader(200)
		_ = exportx.WriteDetailsCSV(m, w)
	case "ledger":
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="`+base+`-weighings.csv"`)
		w.WriteHeader(200)
		_ = exportx.WriteLedgerCSV(m, w)
	default:
		writeErr(w, http.StatusBadRequest, fmt.Errorf("未知 format %q", format))
	}
}

func (s *Server) handleVerify(w http.ResponseWriter, r *http.Request) {
	rep, err := s.store.Verify()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": rep.OK, "report": rep})
}
