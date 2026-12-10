// Package htclient is the HTTP client used by the acceptance drivers. It
// retries transport failures and transient 5xx/429 responses with the same
// request body (and therefore the same business id), which exercises the
// idempotent retry path exactly like a warehouse terminal whose
// acknowledgement was lost.
package htclient

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"sync/atomic"
	"time"
)

// Client talks to a transferd HTTP endpoint.
type Client struct {
	BaseURL string
	HTTP    *http.Client

	// Requests counts HTTP attempts (including retries), used by the crash
	// driver to time the kill mid-batch.
	Requests atomic.Int64
}

// New creates a client with a per-request timeout. Retry loops own their
// backoff; the timeout bounds a single attempt against a hung socket.
func New(baseURL string) *Client {
	return &Client{
		BaseURL: baseURL,
		HTTP: &http.Client{
			Timeout: 20 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:        128,
				MaxIdleConnsPerHost: 32,
				IdleConnTimeout:     90 * time.Second,
			},
		},
	}
}

// APIError carries a non-2xx response.
type APIError struct {
	Status int
	Body   string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("http %d: %s", e.Status, truncate(e.Body, 300))
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "..."
}

// Result is the commit result returned by write endpoints.
type Result struct {
	Sequence   uint64 `json:"sequence"`
	BusinessID string `json:"business_id"`
	Kind       string `json:"kind"`
	Replayed   bool   `json:"replayed"`
}

// SnapshotInfo is a created/persisted snapshot lease.
type SnapshotInfo struct {
	ID       uint64 `json:"id"`
	Seq      uint64 `json:"seq"`
	Label    string `json:"label"`
	OpenedAt string `json:"opened_at"`
}

// Inventory is a full-table export.
type Inventory struct {
	Seq        uint64           `json:"seq"`
	SnapshotID uint64           `json:"snapshot_id,omitempty"`
	Format     string           `json:"format,omitempty"`
	Balances   map[string]int64 `json:"balances"`
	Total      int64            `json:"total"`
}

// LocationBalance is a single-location point query.
type LocationBalance struct {
	Location string `json:"location"`
	Seq      uint64 `json:"seq"`
	Balance  int64  `json:"balance"`
}

// OpDTO is one transaction delta.
type OpDTO struct {
	Loc   string `json:"loc"`
	Delta int64  `json:"delta"`
}

// TxnInfo is a committed transaction record.
type TxnInfo struct {
	Sequence      uint64  `json:"sequence"`
	BusinessID    string  `json:"business_id"`
	Kind          string  `json:"kind"`
	RefBusinessID string  `json:"ref_business_id"`
	CreatedAt     string  `json:"created_at"`
	Ops           []OpDTO `json:"ops"`
}

// StatsDTO mirrors store.Stats.
type StatsDTO struct {
	CommittedTxns     uint64 `json:"committed_txns"`
	AppliedSeq        uint64 `json:"applied_seq"`
	Locations         int    `json:"locations"`
	ActiveSnapshots   int    `json:"active_snapshots"`
	Compactions       uint64 `json:"compactions"`
	LastCheckpointSeq uint64 `json:"last_checkpoint_seq"`
	WALBytes          int64  `json:"wal_bytes"`
	CheckpointBytes   int64  `json:"checkpoint_bytes"`
	Fatal             bool   `json:"fatal"`
}

// do performs one HTTP attempt and decodes an optional JSON response.
func (c *Client) do(ctx context.Context, method, path string, body any, out any) error {
	c.Requests.Add(1)
	var rdr io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rdr = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, rdr)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &APIError{Status: resp.StatusCode, Body: string(raw)}
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("decode response: %w (body: %s)", err, truncate(string(raw), 200))
		}
	}
	return nil
}

// call retries retryable failures with exponential backoff. The same request
// body is re-sent, so business-id idempotency makes retries safe.
func (c *Client) call(ctx context.Context, method, path string, body, out any) error {
	for attempt := 0; ; attempt++ {
		err := c.do(ctx, method, path, body, out)
		if err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var apiErr *APIError
		if asAPIError(err, &apiErr) {
			if !retryableStatus(apiErr.Status) {
				return err
			}
		}
		shift := min(attempt, 6)
		backoff := time.Duration(10<<shift) * time.Millisecond // 10ms..640ms
		jitter := time.Duration(rand.Int64N(int64(8 * time.Millisecond)))
		select {
		case <-time.After(backoff + jitter):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func asAPIError(err error, target **APIError) bool {
	for err != nil {
		if ae, ok := err.(*APIError); ok {
			*target = ae
			return true
		}
		type unwrapper interface{ Unwrap() error }
		if u, ok := err.(unwrapper); ok {
			err = u.Unwrap()
			continue
		}
		return false
	}
	return false
}

func retryableStatus(status int) bool {
	switch status {
	case http.StatusTooManyRequests,
		http.StatusInternalServerError,
		http.StatusBadGateway,
		http.StatusServiceUnavailable,
		http.StatusGatewayTimeout:
		return true
	default:
		return status >= 500
	}
}

// Health checks /healthz without retries.
func (c *Client) Health(ctx context.Context) error {
	return c.do(ctx, http.MethodGet, "/healthz", nil, nil)
}

// WaitHealth polls until the server answers or the deadline passes.
func (c *Client) WaitHealth(ctx context.Context, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for {
		err := c.Health(ctx)
		if err == nil {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("server not healthy after %s: %w", timeout, err)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// Transfer implements workload.Operator.
func (c *Client) Transfer(ctx context.Context, businessID, from, to string, quantity int64) error {
	var res Result
	body := map[string]any{
		"business_id": businessID,
		"from":        from,
		"to":          to,
		"quantity":    quantity,
	}
	return c.call(ctx, http.MethodPost, "/v1/transfers", body, &res)
}

// TransferResult is like Transfer but returns the commit result (used by the
// crash driver to record acknowledged sequences).
func (c *Client) TransferResult(ctx context.Context, businessID, from, to string, quantity int64) (*Result, error) {
	var res Result
	body := map[string]any{
		"business_id": businessID,
		"from":        from,
		"to":          to,
		"quantity":    quantity,
	}
	if err := c.call(ctx, http.MethodPost, "/v1/transfers", body, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

// Reverse implements workload.Operator.
func (c *Client) Reverse(ctx context.Context, businessID, refBusinessID string) error {
	var res Result
	body := map[string]any{"business_id": businessID, "ref_business_id": refBusinessID}
	return c.call(ctx, http.MethodPost, "/v1/reversals", body, &res)
}

// ReverseResult returns the commit result.
func (c *Client) ReverseResult(ctx context.Context, businessID, refBusinessID string) (*Result, error) {
	var res Result
	body := map[string]any{"business_id": businessID, "ref_business_id": refBusinessID}
	if err := c.call(ctx, http.MethodPost, "/v1/reversals", body, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

// Seed seeds initial location balances in one transaction.
func (c *Client) Seed(ctx context.Context, businessID string, locs map[string]int64) (*Result, error) {
	type locBalance struct {
		ID      string `json:"id"`
		Balance int64  `json:"balance"`
	}
	ids := make([]string, 0, len(locs))
	for id := range locs {
		ids = append(ids, id)
	}
	sortStrings(ids)
	lb := make([]locBalance, 0, len(ids))
	for _, id := range ids {
		lb = append(lb, locBalance{ID: id, Balance: locs[id]})
	}
	var res Result
	body := map[string]any{"business_id": businessID, "locations": lb}
	if err := c.call(ctx, http.MethodPost, "/v1/admin/seed", body, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

// CreateSnapshot opens a pinned view.
func (c *Client) CreateSnapshot(ctx context.Context, label string) (*SnapshotInfo, error) {
	var sn SnapshotInfo
	if err := c.call(ctx, http.MethodPost, "/v1/snapshots", map[string]any{"label": label}, &sn); err != nil {
		return nil, err
	}
	return &sn, nil
}

// CloseSnapshot releases a lease.
func (c *Client) CloseSnapshot(ctx context.Context, id uint64) error {
	return c.call(ctx, http.MethodDelete, fmt.Sprintf("/v1/snapshots/%d", id), nil, nil)
}

// Inventory exports a view by snapshot id (or explicit sequence).
func (c *Client) Inventory(ctx context.Context, snapshotID uint64, seq uint64) (*Inventory, error) {
	path := "/v1/inventory"
	switch {
	case snapshotID != 0:
		path += fmt.Sprintf("?snapshot=%d", snapshotID)
	case seq != 0:
		path += fmt.Sprintf("?seq=%d", seq)
	}
	var inv Inventory
	if err := c.call(ctx, http.MethodGet, path, nil, &inv); err != nil {
		return nil, err
	}
	return &inv, nil
}

// LocationBalance queries one location in a view.
func (c *Client) LocationBalance(ctx context.Context, loc string, snapshotID uint64, seq uint64) (*LocationBalance, error) {
	path := "/v1/locations/" + loc
	switch {
	case snapshotID != 0:
		path += fmt.Sprintf("?snapshot=%d", snapshotID)
	case seq != 0:
		path += fmt.Sprintf("?seq=%d", seq)
	}
	var lb LocationBalance
	if err := c.call(ctx, http.MethodGet, path, nil, &lb); err != nil {
		return nil, err
	}
	return &lb, nil
}

// GetTxn fetches a committed business record.
func (c *Client) GetTxn(ctx context.Context, businessID string) (*TxnInfo, error) {
	var txn TxnInfo
	if err := c.call(ctx, http.MethodGet, "/v1/txns/"+businessID, nil, &txn); err != nil {
		return nil, err
	}
	return &txn, nil
}

// Stats fetches engine stats.
func (c *Client) Stats(ctx context.Context) (*StatsDTO, error) {
	var st StatsDTO
	if err := c.call(ctx, http.MethodGet, "/v1/stats", nil, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

// Compact forces one compaction.
func (c *Client) Compact(ctx context.Context) (*StatsDTO, error) {
	var st StatsDTO
	if err := c.call(ctx, http.MethodPost, "/v1/admin/compact", map[string]any{}, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func sortStrings(xs []string) {
	for i := 1; i < len(xs); i++ {
		for j := i; j > 0 && xs[j-1] > xs[j]; j-- {
			xs[j-1], xs[j] = xs[j], xs[j-1]
		}
	}
}
