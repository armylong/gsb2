package httpsrv_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"weighbatch/internal/exportx"
	"weighbatch/internal/httpsrv"
	"weighbatch/internal/store"
)

func TestHTTPServerEndToEnd(t *testing.T) {
	st, err := store.Open(store.Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	srv := httptest.NewServer(httpsrv.New(st).Handler())
	defer srv.Close()

	get := func(path string) (int, map[string]any) {
		t.Helper()
		resp, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		return resp.StatusCode, m
	}
	post := func(path string, body string) (int, map[string]any) {
		t.Helper()
		resp, err := http.Post(srv.URL+path, "application/json", bytes.NewReader([]byte(body)))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		return resp.StatusCode, m
	}

	// 首页内嵌 UI。
	resp, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	idx, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !bytes.Contains(idx, []byte("称量批次")) {
		t.Fatalf("index status=%d len=%d", resp.StatusCode, len(idx))
	}

	if code, m := post("/api/batches", `{"id":"WEB1","name":"网页批次","unit":"g"}`); code != 200 || m["ok"] != true {
		t.Fatalf("create batch code=%d m=%v", code, m)
	}
	if code, m := post("/api/batches/WEB1/readings", `{"sample_id":"S1","value":12.5,"operator":"web"}`); code != 200 || m["ok"] != true {
		t.Fatalf("add reading code=%d m=%v", code, m)
	}
	if code, m := post("/api/batches/WEB1/readings", `{"sample_id":"S2","value":3.25}`); code != 200 {
		t.Fatalf("add reading2 code=%d m=%v", code, m)
	}
	if code, m := get("/api/batches/WEB1/preview?limit=200"); code != 200 {
		t.Fatalf("preview code=%d", code)
	} else {
		rows := m["rows"].([]any)
		if len(rows) != 2 {
			t.Fatalf("preview rows=%d want 2", len(rows))
		}
	}
	if code, m := post("/api/batches/WEB1/seal", `{"key":"web-k1"}`); code != 200 || m["ok"] != true {
		t.Fatalf("seal code=%d m=%v", code, m)
	}
	// 导出端点下载 JSON 并做一致性校验。
	resp, err = http.Get(srv.URL + "/api/batches/WEB1/export?version=1&format=json")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !bytes.Contains(raw, []byte(`"version": 1`)) {
		t.Fatalf("export status=%d", resp.StatusCode)
	}
	res, err := exportx.VerifyBundle(bytes.NewReader(raw))
	if err != nil || !res.OK {
		t.Fatalf("http export verify: %v %+v", err, res)
	}
	// CSV 导出。
	resp, _ = http.Get(srv.URL + "/api/batches/WEB1/export?version=1&format=csv")
	csvRaw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !bytes.HasPrefix(csvRaw, []byte("batch_id,version,version_label")) {
		t.Fatalf("csv export bad prefix: %q", csvRaw[:min2(60, len(csvRaw))])
	}
	if code, m := get("/api/verify"); code != 200 || m["ok"] != true {
		t.Fatalf("verify code=%d m=%v", code, m)
	}
	// 未知批次 404。
	if code, _ := get("/api/batches/NOPE"); code != 404 {
		t.Fatalf("missing batch status=%d want 404", code)
	}
}

func min2(a, b int) int {
	if a < b {
		return a
	}
	return b
}
