// Package httpapi exposes the transfer ledger over a local HTTP interface:
// transfers, reversals, idempotent retries, pinned snapshots, full inventory
// export (JSON/CSV), single-location point queries and admin operations.
package httpapi

import (
	"context"
	"embed"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"gsb50120/internal/store"
)

//go:embed web/index.html
var webFS embed.FS

// Server wires the store to HTTP routes.
type Server struct {
	st  *store.Store
	mux *http.ServeMux
	log *log.Logger
}

// New creates an HTTP server handler wrapper.
func New(st *store.Store) *Server {
	s := &Server{
		st:  st,
		mux: http.NewServeMux(),
		log: log.New(log.Writer(), "[httpapi] ", log.LstdFlags|log.Lmicroseconds),
	}
	s.routes()
	return s
}

// Handler returns the routed http.Handler with logging middleware.
func (s *Server) Handler() http.Handler { return s.logRequests(s.mux) }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", s.handleHealth)
	s.mux.HandleFunc("POST /v1/transfers", s.handleTransfer)
	s.mux.HandleFunc("POST /v1/reversals", s.handleReversal)
	s.mux.HandleFunc("POST /v1/snapshots", s.handleOpenSnapshot)
	s.mux.HandleFunc("DELETE /v1/snapshots/{id}", s.handleCloseSnapshot)
	s.mux.HandleFunc("GET /v1/inventory", s.handleInventory)
	s.mux.HandleFunc("GET /v1/locations/{loc}", s.handleLocation)
	s.mux.HandleFunc("GET /v1/txns/{biz}", s.handleTxn)
	s.mux.HandleFunc("GET /v1/stats", s.handleStats)
	s.mux.HandleFunc("POST /v1/admin/seed", s.handleSeed)
	s.mux.HandleFunc("POST /v1/admin/compact", s.handleCompact)

	webSub, _ := fs.Sub(webFS, "web")
	s.mux.Handle("GET /", http.FileServer(http.FS(webSub)))
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "time": time.Now().UnixNano()})
}

type transferRequest struct {
	BusinessID string `json:"business_id"`
	From       string `json:"from"`
	To         string `json:"to"`
	Quantity   int64  `json:"quantity"`
}

func (s *Server) handleTransfer(w http.ResponseWriter, r *http.Request) {
	var req transferRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.BusinessID = strings.TrimSpace(firstNonEmpty(req.BusinessID, r.Header.Get("Idempotency-Key")))
	if req.BusinessID == "" {
		writeError(w, http.StatusBadRequest, "business_id is required")
		return
	}
	res, err := s.st.Transfer(r.Context(), req.BusinessID, strings.TrimSpace(req.From), strings.TrimSpace(req.To), req.Quantity)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resultDTO(res))
}

type reversalRequest struct {
	BusinessID    string `json:"business_id"`
	RefBusinessID string `json:"ref_business_id"`
}

func (s *Server) handleReversal(w http.ResponseWriter, r *http.Request) {
	var req reversalRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.BusinessID = strings.TrimSpace(firstNonEmpty(req.BusinessID, r.Header.Get("Idempotency-Key")))
	if req.BusinessID == "" {
		writeError(w, http.StatusBadRequest, "business_id is required")
		return
	}
	if strings.TrimSpace(req.RefBusinessID) == "" {
		writeError(w, http.StatusBadRequest, "ref_business_id is required")
		return
	}
	res, err := s.st.Reverse(r.Context(), req.BusinessID, strings.TrimSpace(req.RefBusinessID))
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resultDTO(res))
}

type snapshotRequest struct {
	Label string `json:"label"`
}

func (s *Server) handleOpenSnapshot(w http.ResponseWriter, r *http.Request) {
	var req snapshotRequest
	_ = json.NewDecoder(r.Body).Decode(&req) // body optional
	sn, err := s.st.OpenSnapshot(strings.TrimSpace(req.Label))
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snapshotDTO(sn))
}

func (s *Server) handleCloseSnapshot(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	if err := s.st.CloseSnapshot(id); err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"closed": id})
}

// viewQuery resolves ?snapshot=ID or ?seq=N into a sequence and optional
// snapshot id. Exactly one may be given; neither means latest.
func (s *Server) viewQuery(r *http.Request) (seq uint64, snapshotID uint64, err error) {
	q := r.URL.Query()
	if v := q.Get("snapshot"); v != "" {
		id, perr := strconv.ParseUint(v, 10, 64)
		if perr != nil {
			return 0, 0, fmt.Errorf("invalid snapshot id %q", v)
		}
		sn, gerr := s.st.GetSnapshot(id)
		if gerr != nil {
			return 0, 0, gerr
		}
		return sn.Seq, id, nil
	}
	if v := q.Get("seq"); v != "" {
		seq, perr := strconv.ParseUint(v, 10, 64)
		if perr != nil {
			return 0, 0, fmt.Errorf("invalid seq %q", v)
		}
		return seq, 0, nil
	}
	return s.st.LatestSeq(), 0, nil
}

func (s *Server) handleInventory(w http.ResponseWriter, r *http.Request) {
	seq, snapID, err := s.viewQuery(r)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	balances, err := s.st.ExportAt(seq)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	total := int64(0)
	for _, b := range balances {
		total += b
	}
	if r.URL.Query().Get("format") == "csv" {
		writeInventoryCSV(w, seq, snapID, balances)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"seq":         seq,
		"snapshot_id": snapID,
		"count":       len(balances),
		"total":       total,
		"balances":    balances,
	})
}

func writeInventoryCSV(w http.ResponseWriter, seq uint64, snapID uint64, balances map[string]int64) {
	ids := make([]string, 0, len(balances))
	for id := range balances {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"inventory-seq-%d.csv\"", seq))
	w.WriteHeader(http.StatusOK)
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"location", "balance", "seq", "snapshot_id"})
	for _, id := range ids {
		_ = cw.Write([]string{id, strconv.FormatInt(balances[id], 10), strconv.FormatUint(seq, 10), strconv.FormatUint(snapID, 10)})
	}
	cw.Flush()
}

func (s *Server) handleLocation(w http.ResponseWriter, r *http.Request) {
	loc := r.PathValue("loc")
	if loc == "" {
		writeError(w, http.StatusBadRequest, "location is required")
		return
	}
	seq, snapID, err := s.viewQuery(r)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	bal, err := s.st.BalanceAt(seq, loc)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"location":    loc,
		"seq":         seq,
		"snapshot_id": snapID,
		"balance":     bal,
	})
}

func (s *Server) handleTxn(w http.ResponseWriter, r *http.Request) {
	biz := r.PathValue("biz")
	rec, ok := s.st.GetTxn(biz)
	if !ok {
		writeError(w, http.StatusNotFound, fmt.Sprintf("business transaction %q not found", biz))
		return
	}
	ops := make([]map[string]any, 0, len(rec.Ops))
	for _, op := range rec.Ops {
		ops = append(ops, map[string]any{"loc": op.Loc, "delta": op.Delta})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"sequence":        rec.Seq,
		"business_id":     rec.BizID,
		"kind":            rec.Kind.String(),
		"ref_business_id": rec.RefBizID,
		"created_at":      rec.CreatedAt.Format(time.RFC3339Nano),
		"ops":             ops,
	})
}

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	st := s.st.Stats()
	writeJSON(w, http.StatusOK, map[string]any{
		"committed_txns":      st.CommittedTxns,
		"applied_seq":         st.AppliedSeq,
		"locations":           st.Locations,
		"active_snapshots":    st.ActiveSnapshots,
		"compactions":         st.Compactions,
		"last_checkpoint_seq": st.LastCheckpointSeq,
		"wal_bytes":           st.WALBytes,
		"checkpoint_bytes":    st.CheckpointBytes,
		"fatal":               st.Fatal,
	})
}

type seedLocation struct {
	ID      string `json:"id"`
	Balance int64  `json:"balance"`
}

type seedRequest struct {
	BusinessID string         `json:"business_id"`
	Locations  []seedLocation `json:"locations"`
}

func (s *Server) handleSeed(w http.ResponseWriter, r *http.Request) {
	var req seedRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.BusinessID = strings.TrimSpace(firstNonEmpty(req.BusinessID, r.Header.Get("Idempotency-Key")))
	if req.BusinessID == "" {
		req.BusinessID = "seed"
	}
	if len(req.Locations) == 0 {
		writeError(w, http.StatusBadRequest, "locations must not be empty")
		return
	}
	// Canonical order makes the seed record and its retries deterministic.
	sort.Slice(req.Locations, func(i, j int) bool { return req.Locations[i].ID < req.Locations[j].ID })
	ops := make([]store.Op, 0, len(req.Locations))
	for _, l := range req.Locations {
		if strings.TrimSpace(l.ID) == "" || l.Balance <= 0 {
			writeError(w, http.StatusBadRequest, "each seed location needs a non-empty id and positive balance")
			return
		}
		ops = append(ops, store.Op{Loc: strings.TrimSpace(l.ID), Delta: l.Balance})
	}
	res, err := s.st.SeedLocations(r.Context(), req.BusinessID, ops)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resultDTO(res))
}

func (s *Server) handleCompact(w http.ResponseWriter, r *http.Request) {
	if err := s.st.CompactNow(); err != nil {
		writeStoreError(w, err)
		return
	}
	st := s.st.Stats()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                  true,
		"compactions":         st.Compactions,
		"last_checkpoint_seq": st.LastCheckpointSeq,
		"wal_bytes":           st.WALBytes,
		"checkpoint_bytes":    st.CheckpointBytes,
	})
}

// ---- helpers ----

func resultDTO(res *store.SubmitResult) map[string]any {
	return map[string]any{
		"sequence":    res.Sequence,
		"business_id": res.BusinessID,
		"kind":        res.Kind.String(),
		"replayed":    res.Replayed,
		"ops":         res.Ops,
	}
}

func snapshotDTO(sn *store.Snapshot) map[string]any {
	return map[string]any{
		"id":        sn.ID,
		"seq":       sn.Seq,
		"label":     sn.Label,
		"opened_at": sn.OpenedAt.Format(time.RFC3339Nano),
	}
}

func parseID(w http.ResponseWriter, r *http.Request) (uint64, bool) {
	v := r.PathValue("id")
	id, err := strconv.ParseUint(v, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid snapshot id")
		return 0, false
	}
	return id, true
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<20))
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg, "status": status})
}

func writeStoreError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	var msg string
	switch {
	case errors.Is(err, store.ErrInvalidRequest):
		status = http.StatusBadRequest
	case errors.Is(err, store.ErrInsufficientBalance):
		status = http.StatusConflict
	case errors.Is(err, store.ErrBizConflict):
		status = http.StatusConflict
	case errors.Is(err, store.ErrRefNotFound), errors.Is(err, store.ErrSnapshotNotFound):
		status = http.StatusNotFound
	case errors.Is(err, store.ErrSequenceOutOfRange):
		status = http.StatusBadRequest
	case errors.Is(err, store.ErrClosed):
		status = http.StatusServiceUnavailable
	case errors.Is(err, store.ErrFatal):
		status = http.StatusInternalServerError
	default:
		msg = err.Error()
	}
	if msg == "" {
		msg = err.Error()
	}
	writeError(w, status, msg)
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		if strings.HasPrefix(r.URL.Path, "/v1/") || r.URL.Path == "/healthz" {
			s.log.Printf("%s %s -> %d in %s", r.Method, r.URL.RequestURI(), rec.status, time.Since(start).Round(time.Microsecond))
		}
	})
}

// Shutdown is a convenience for the server process.
func Shutdown(ctx context.Context, srv *http.Server) error { return srv.Shutdown(ctx) }
