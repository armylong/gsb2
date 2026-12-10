package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"gsb50120/internal/httpapi"
	"gsb50120/internal/store"
)

func newTestServer(t *testing.T) (*httptest.Server, *store.Store) {
	t.Helper()
	cfg := store.DefaultConfig(t.TempDir())
	cfg.BatchWait = time.Millisecond
	cfg.CompactEvery = 1_000_000
	st, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	srv := httptest.NewServer(httpapi.New(st).Handler())
	t.Cleanup(func() {
		srv.Close()
		_ = st.Close()
	})
	return srv, st
}

func doJSON(t *testing.T, client *http.Client, method, url string, body any) (int, map[string]any, string) {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		rdr = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, url, rdr)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	return resp.StatusCode, m, string(raw)
}

func TestHTTPAPIEndToEnd(t *testing.T) {
	srv, _ := newTestServer(t)
	c := srv.Client()
	base := srv.URL

	// Embedded console and health.
	if code, _, _ := doJSON(t, c, http.MethodGet, base+"/healthz", nil); code != 200 {
		t.Fatalf("healthz status=%d", code)
	}
	resp, err := c.Get(base + "/")
	if err != nil {
		t.Fatal(err)
	}
	home, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(home), "货位调拨记录库") {
		t.Fatalf("console page status=%d len=%d", resp.StatusCode, len(home))
	}

	// Seed three locations in one transaction.
	code, m, _ := doJSON(t, c, http.MethodPost, base+"/v1/admin/seed", map[string]any{
		"business_id": "seed",
		"locations": []map[string]any{
			{"id": "A", "balance": 1_000_000},
			{"id": "B", "balance": 1_000_000},
			{"id": "C", "balance": 1_000_000},
		},
	})
	if code != 200 || m["sequence"].(float64) != 1 {
		t.Fatalf("seed: code=%d body=%v", code, m)
	}

	// Pin the seed view before any transfer.
	code, m, _ = doJSON(t, c, http.MethodPost, base+"/v1/snapshots", map[string]any{"label": "old"})
	if code != 200 || m["id"].(float64) != 1 || m["seq"].(float64) != 1 {
		t.Fatalf("snapshot: code=%d body=%v", code, m)
	}

	// Transfer + idempotent retry.
	code, m, _ = doJSON(t, c, http.MethodPost, base+"/v1/transfers", map[string]any{
		"business_id": "T-1", "from": "A", "to": "B", "quantity": 10,
	})
	if code != 200 || m["sequence"].(float64) != 2 || m["replayed"].(bool) {
		t.Fatalf("transfer: code=%d body=%v", code, m)
	}
	code, m, _ = doJSON(t, c, http.MethodPost, base+"/v1/transfers", map[string]any{
		"business_id": "T-1", "from": "A", "to": "B", "quantity": 10,
	})
	if code != 200 || !m["replayed"].(bool) || m["sequence"].(float64) != 2 {
		t.Fatalf("transfer retry: code=%d body=%v", code, m)
	}

	// Overdraft -> 409 and no commit.
	code, _, _ = doJSON(t, c, http.MethodPost, base+"/v1/transfers", map[string]any{
		"business_id": "T-bad", "from": "A", "to": "B", "quantity": 9_999_999,
	})
	if code != http.StatusConflict {
		t.Fatalf("overdraft status=%d want 409", code)
	}
	// Bad request -> 400.
	code, _, _ = doJSON(t, c, http.MethodPost, base+"/v1/transfers", map[string]any{
		"business_id": "T-zero", "from": "A", "to": "B", "quantity": 0,
	})
	if code != http.StatusBadRequest {
		t.Fatalf("zero qty status=%d want 400", code)
	}

	// Reversal and its retry.
	code, m, _ = doJSON(t, c, http.MethodPost, base+"/v1/reversals", map[string]any{
		"business_id": "R-1", "ref_business_id": "T-1",
	})
	if code != 200 || m["kind"] != "reversal" || m["sequence"].(float64) != 3 {
		t.Fatalf("reversal: code=%d body=%v", code, m)
	}
	code, m, _ = doJSON(t, c, http.MethodPost, base+"/v1/reversals", map[string]any{
		"business_id": "R-1", "ref_business_id": "T-1",
	})
	if code != 200 || !m["replayed"].(bool) {
		t.Fatalf("reversal retry: code=%d body=%v", code, m)
	}
	// Missing reference -> 404.
	code, _, _ = doJSON(t, c, http.MethodPost, base+"/v1/reversals", map[string]any{
		"business_id": "R-x", "ref_business_id": "nope",
	})
	if code != http.StatusNotFound {
		t.Fatalf("missing ref status=%d want 404", code)
	}

	// Old snapshot view still shows seed balances, full table and point agree.
	code, inv, _ := doJSON(t, c, http.MethodGet, base+"/v1/inventory?snapshot=1", nil)
	if code != 200 {
		t.Fatalf("snapshot inventory status=%d", code)
	}
	bal := inv["balances"].(map[string]any)
	for _, loc := range []string{"A", "B", "C"} {
		if bal[loc].(float64) != 1_000_000 {
			t.Fatalf("snapshot balance %s=%v", loc, bal[loc])
		}
	}
	code, lb, _ := doJSON(t, c, http.MethodGet, base+"/v1/locations/A?snapshot=1", nil)
	if code != 200 || lb["balance"].(float64) != 1_000_000 || lb["seq"].(float64) != 1 {
		t.Fatalf("point query old snapshot: code=%d body=%v", code, lb)
	}

	// Latest view is back to seed after the reversal.
	code, latest, _ := doJSON(t, c, http.MethodGet, base+"/v1/inventory", nil)
	if code != 200 {
		t.Fatalf("latest inventory status=%d", code)
	}
	latestBal := latest["balances"].(map[string]any)
	if latestBal["A"].(float64) != 1_000_000 || latestBal["B"].(float64) != 1_000_000 {
		t.Fatalf("latest balances not restored: %v", latestBal)
	}

	// CSV export.
	resp, err = c.Get(base + "/v1/inventory?format=csv")
	if err != nil {
		t.Fatal(err)
	}
	csvRaw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Content-Type"), "text/csv") ||
		!strings.HasPrefix(string(csvRaw), "location,balance,seq,snapshot_id") {
		t.Fatalf("csv export status=%d ct=%q body=%s", resp.StatusCode, resp.Header.Get("Content-Type"), string(csvRaw[:min(200, len(csvRaw))]))
	}

	// Txn lookup and stats.
	code, txn, _ := doJSON(t, c, http.MethodGet, base+"/v1/txns/T-1", nil)
	if code != 200 || txn["kind"] != "transfer" || len(txn["ops"].([]any)) != 2 {
		t.Fatalf("txn lookup: code=%d body=%v", code, txn)
	}
	code, _, _ = doJSON(t, c, http.MethodGet, base+"/v1/txns/missing", nil)
	if code != 404 {
		t.Fatalf("missing txn status=%d want 404", code)
	}
	code, stats, _ := doJSON(t, c, http.MethodGet, base+"/v1/stats", nil)
	if code != 200 || stats["committed_txns"].(float64) != 3 {
		t.Fatalf("stats: code=%d body=%v", code, stats)
	}

	// Forced compaction and error mappings.
	code, compact, _ := doJSON(t, c, http.MethodPost, base+"/v1/admin/compact", map[string]any{})
	if code != 200 || compact["ok"] != true {
		t.Fatalf("compact: code=%d body=%v", code, compact)
	}
	code, _, _ = doJSON(t, c, http.MethodGet, base+"/v1/inventory?seq=999999", nil)
	if code != 400 {
		t.Fatalf("future seq status=%d want 400", code)
	}
	code, _, _ = doJSON(t, c, http.MethodGet, base+"/v1/inventory?snapshot=999", nil)
	if code != 404 {
		t.Fatalf("missing snapshot status=%d want 404", code)
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
