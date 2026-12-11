package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"ohist/internal/archive"
)

func newTestServer(t *testing.T) (*Server, *archive.Store) {
	t.Helper()
	s, err := archive.Open(t.TempDir(), archive.Options{RetainVersions: 4})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return New(s), s
}

func post(t *testing.T, srv *Server, path string, body any) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(b))
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func get(t *testing.T, srv *Server, path string) (*httptest.ResponseRecorder, any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	var out any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func TestHTTPPublishRetractAndPage(t *testing.T) {
	srv, _ := newTestServer(t)
	items := []archive.Excerpt{
		{ID: 1, IntervieweeID: 1, IntervieweeName: "甲", Group: "A", Text: "一"},
		{ID: 2, IntervieweeID: 2, IntervieweeName: "甲", Group: "A", Text: "一"},
		{ID: 3, IntervieweeID: 3, IntervieweeName: "乙", Group: "B", Text: "二"},
	}
	rec, _ := post(t, srv, "/v1/publish", map[string]any{"biz_id": "b1", "excerpts": items})
	if rec.Code != http.StatusCreated {
		t.Fatalf("publish %d: %s", rec.Code, rec.Body.String())
	}
	rec, body := get(t, srv, "/v1/versions/1")
	if rec.Code != 200 {
		t.Fatalf("view %d", rec.Code)
	}
	vv := body.(map[string]any)
	if vv["total"].(float64) != 3 {
		t.Fatalf("view total %v", vv["total"])
	}
	rec, body = get(t, srv, "/v1/versions/1/excerpts?limit=2")
	if rec.Code != 200 {
		t.Fatalf("page %d", rec.Code)
	}
	pg := body.(map[string]any)
	if len(pg["items"].([]any)) != 2 || pg["has_more"] != true {
		t.Fatalf("page %+v", pg)
	}
	cursor := pg["next_cursor"].(string)
	rec, body = get(t, srv, "/v1/versions/1/excerpts?limit=2&cursor="+cursor)
	pg = body.(map[string]any)
	items2 := pg["items"].([]any)
	if len(items2) != 1 {
		t.Fatalf("page2 %+v", pg)
	}
	// Retract interviewee 1; excerpt 2 with the same name/text stays.
	rec, _ = post(t, srv, "/v1/retract", map[string]any{"biz_id": "w1", "interviewees": []int64{1}})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("retract %d: %s", rec.Code, rec.Body.String())
	}
	if rec, _ := get(t, srv, "/v1/excerpts/1?version=1"); rec.Code != 404 {
		t.Fatalf("hidden get %d", rec.Code)
	}
	if rec, _ := get(t, srv, "/v1/excerpts/2?version=1"); rec.Code != 200 {
		t.Fatalf("visible get %d", rec.Code)
	}
	rec, body = get(t, srv, "/v1/versions/1/excerpts?limit=5")
	pg = body.(map[string]any)
	if len(pg["items"].([]any)) != 2 {
		t.Fatalf("after retract page %+v", pg)
	}
	// Idempotent replay via HTTP.
	rec, _ = post(t, srv, "/v1/publish", map[string]any{"biz_id": "b1", "excerpts": items})
	if rec.Code != http.StatusOK {
		t.Fatalf("idempotent publish %d", rec.Code)
	}
	rec, _ = post(t, srv, "/v1/retract", map[string]any{"biz_id": "w1", "interviewees": []int64{1}})
	if rec.Code != http.StatusOK {
		t.Fatalf("idempotent retract %d", rec.Code)
	}
}

func TestHTTPExportConsistency(t *testing.T) {
	srv, _ := newTestServer(t)
	var items []archive.Excerpt
	for i := 0; i < 30; i++ {
		items = append(items, archive.Excerpt{ID: int64(i + 1), IntervieweeID: int64(i%5) + 1, Group: fmt.Sprintf("G%d", i%3), Text: "x"})
	}
	if rec, _ := post(t, srv, "/v1/publish", map[string]any{"biz_id": "b", "excerpts": items}); rec.Code != 201 {
		t.Fatal("publish")
	}
	if rec, _ := post(t, srv, "/v1/retract", map[string]any{"biz_id": "w", "interviewees": []int64{2}}); rec.Code != 202 {
		t.Fatal("retract")
	}
	_, body := get(t, srv, "/v1/versions/1")
	vv := body.(map[string]any)
	_, body = get(t, srv, "/v1/versions/1/export")
	exp := body.(map[string]any)
	if exp["total"].(float64) != vv["total"].(float64) {
		t.Fatalf("export total %v view %v", exp["total"], vv["total"])
	}
	if exp["exported_total"].(float64) != vv["total"].(float64) {
		t.Fatalf("exported %v view %v", exp["exported_total"], vv["total"])
	}
	// CSV export must not contain the withdrawn interviewee.
	req := httptest.NewRequest(http.MethodGet, "/v1/versions/1/export?format=csv", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("csv %d", rec.Code)
	}
	if bytes.Contains(rec.Body.Bytes(), []byte(",2,")) {
		// Interviewee id 2 is column 2; ensure no row has it.
		lines := bytes.Split(rec.Body.Bytes(), []byte("\n"))
		for _, ln := range lines[1:] {
			fields := bytes.Split(bytes.TrimSpace(ln), []byte(","))
			if len(fields) > 1 && string(fields[1]) == "2" {
				t.Fatalf("csv leaked withdrawn row: %s", ln)
			}
		}
	}
}
