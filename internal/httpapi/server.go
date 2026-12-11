package httpapi

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"ohist/internal/archive"
)

// Server exposes the archive over HTTP/JSON plus CSV export.
type Server struct {
	store *archive.Store
	mux   *http.ServeMux
}

func New(store *archive.Store) *Server {
	s := &Server{store: store, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.mux.ServeHTTP(w, r) }

func (s *Server) routes() {
	s.mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	s.mux.HandleFunc("/v1/versions", s.handleVersions)
	s.mux.HandleFunc("/v1/versions/", s.handleVersionSub)
	s.mux.HandleFunc("/v1/excerpts/", s.handleExcerpt)
	s.mux.HandleFunc("/v1/publish", s.handlePublish)
	s.mux.HandleFunc("/v1/retract", s.handleRetract)
	s.mux.HandleFunc("/v1/stats", s.handleStats)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	code := http.StatusInternalServerError
	switch {
	case errors.Is(err, archive.ErrNotFound):
		code = http.StatusNotFound
	case errors.Is(err, archive.ErrVersionUnknown):
		code = http.StatusNotFound
	case errors.Is(err, archive.ErrVersionExpired):
		code = http.StatusGone
	case errors.Is(err, archive.ErrBadCursor), errors.Is(err, archive.ErrBadRequest), errors.Is(err, archive.ErrConflict):
		code = http.StatusBadRequest
	case errors.Is(err, archive.ErrClosed):
		code = http.StatusServiceUnavailable
	}
	writeJSON(w, code, map[string]any{"error": err.Error()})
}

func (s *Server) handleVersions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": s.store.ListVersions()})
}

// /v1/versions/{version}          -> catalog summary
// /v1/versions/{version}/excerpts -> paged excerpts (?cursor=&limit=)
// /v1/versions/{version}/export   -> full summary export (JSON or CSV)
func (s *Server) handleVersionSub(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/v1/versions/")
	parts := strings.Split(rest, "/")
	ver, err := strconv.ParseUint(parts[0], 10, 64)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad version"})
		return
	}
	switch {
	case len(parts) == 1:
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
			return
		}
		rd := s.store
		vv, err := queryView(rd, ver)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, vv)
	case len(parts) == 2 && parts[1] == "excerpts":
		s.handlePage(w, r, ver)
	case len(parts) == 2 && parts[1] == "export":
		s.handleExport(w, r, ver)
	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "unknown path"})
	}
}

func queryView(s *archive.Store, ver uint64) (archive.VersionView, error) {
	for _, v := range s.ListVersions() {
		if v.Version == ver {
			return v, nil
		}
	}
	// Distinguish expired from never-existing via ListVersions bounds.
	vs := s.ListVersions()
	if len(vs) > 0 {
		if ver > vs[0].Version {
			return archive.VersionView{}, archive.ErrVersionUnknown
		}
		if ver < vs[len(vs)-1].Version {
			return archive.VersionView{}, archive.ErrVersionExpired
		}
	}
	return archive.VersionView{}, archive.ErrVersionUnknown
}

func (s *Server) handlePage(w http.ResponseWriter, r *http.Request, ver uint64) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	limit := 50
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 || n > 500 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad limit"})
			return
		}
		limit = n
	}
	cursor := r.URL.Query().Get("cursor")
	pg, err := s.store.Page(ver, cursor, limit)
	if err != nil {
		writeErr(w, err)
		return
	}
	if pg.Items == nil {
		pg.Items = []archive.Excerpt{}
	}
	writeJSON(w, http.StatusOK, pg)
}

func (s *Server) handleExcerpt(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	idStr := strings.TrimPrefix(r.URL.Path, "/v1/excerpts/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad excerpt id"})
		return
	}
	var ver uint64
	if v := r.URL.Query().Get("version"); v != "" {
		ver, err = strconv.ParseUint(v, 10, 64)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad version"})
			return
		}
	}
	e, err := s.store.Get(ver, id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

type publishReq struct {
	BizID    string            `json:"biz_id"`
	Excerpts []archive.Excerpt `json:"excerpts"`
}

func (s *Server) handlePublish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST only"})
		return
	}
	var req publishReq
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	res, err := s.store.Publish(req.BizID, req.Excerpts)
	if err != nil {
		writeErr(w, err)
		return
	}
	code := http.StatusCreated
	if res.Idempotent {
		code = http.StatusOK
	}
	writeJSON(w, code, res)
}

type retractReq struct {
	BizID        string  `json:"biz_id"`
	Interviewees []int64 `json:"interviewees"`
}

func (s *Server) handleRetract(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST only"})
		return
	}
	var req retractReq
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	res, err := s.store.Retract(req.BizID, req.Interviewees)
	if err != nil {
		writeErr(w, err)
		return
	}
	code := http.StatusAccepted
	if res.Idempotent {
		code = http.StatusOK
	}
	writeJSON(w, code, res)
}

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.store.Stats())
}

func decodeBody(r *http.Request, v any) error {
	if r.Body == nil {
		return fmt.Errorf("empty body")
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 64<<20))
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("decode: %w", err)
	}
	return nil
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request, ver uint64) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	view, err := queryView(s.store, ver)
	if err != nil {
		writeErr(w, err)
		return
	}
	if r.URL.Query().Get("format") == "csv" {
		s.exportCSV(w, ver, view)
		return
	}
	s.exportJSON(w, ver, view)
}

type exportSummary struct {
	Version       uint64               `json:"version"`
	Total         int64                `json:"total"`
	Groups        []archive.GroupCount `json:"groups"`
	Excerpts      []archive.Excerpt    `json:"excerpts"`
	ExportedTotal int64                `json:"exported_total"`
}

func (s *Server) exportJSON(w http.ResponseWriter, ver uint64, view archive.VersionView) {
	sum := exportSummary{Version: ver, Total: view.Total, Groups: view.Groups}
	_, err := s.store.ExportAll(ver, func(e *archive.Excerpt, g string) error {
		sum.Excerpts = append(sum.Excerpts, *e)
		sum.ExportedTotal++
		return nil
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	if sum.Excerpts == nil {
		sum.Excerpts = []archive.Excerpt{}
	}
	if sum.ExportedTotal != view.Total {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": "snapshot changed during export",
			"total": view.Total, "exported": sum.ExportedTotal,
		})
		return
	}
	writeJSON(w, http.StatusOK, sum)
}

func (s *Server) exportCSV(w http.ResponseWriter, ver uint64, view archive.VersionView) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=version-%d.csv", ver))
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"id", "interviewee_id", "interviewee_name", "group", "text"})
	var n int64
	_, err := s.store.ExportAll(ver, func(e *archive.Excerpt, g string) error {
		n++
		return cw.Write([]string{
			strconv.FormatInt(e.ID, 10), strconv.FormatInt(e.IntervieweeID, 10),
			e.IntervieweeName, e.Group, e.Text,
		})
	})
	if err != nil {
		cw.Flush()
		return
	}
	cw.Flush()
	_ = n
}
