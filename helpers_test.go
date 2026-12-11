package filterreg

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// mustOpen opens a registry and arranges cleanup. Tests that need to simulate
// a crash use Open directly with crashClose instead.
func mustOpen(t *testing.T, dir string, opts ...Options) *DB {
	t.Helper()
	var o Options
	if len(opts) > 0 {
		o = opts[0]
	}
	db, err := Open(dir, o)
	if err != nil {
		t.Fatalf("Open(%s): %v", dir, err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

// seedBatch registers one batch with one camera, nRaw raw frames and one
// calibration version (plus two calibration plates). It returns the receipt
// and the raw frame ids in time order.
func seedBatch(t *testing.T, db *DB, batch BatchID, cam CameraID, nRaw int, committer string) (*Receipt, []FrameID) {
	t.Helper()
	base := int64(1700000000000)
	seq := CameraSequence{
		Camera: cam,
		Cal: &CalInput{
			Payload: []byte(fmt.Sprintf("cal-%s-%s-v1", batch, cam)),
			Params:  map[string]string{"gain": "1.0", "batch": string(batch)},
			Note:    "initial calibration",
			Frames: []FrameInput{
				{Seq: 1, Time: base, Path: fmt.Sprintf("/disk/%s/bias.fits", cam), Size: 100, SHA256: shaHex(1)},
				{Seq: 2, Time: base + 1000, Path: fmt.Sprintf("/disk/%s/flat.fits", cam), Size: 200, SHA256: shaHex(2)},
			},
		},
	}
	for i := 0; i < nRaw; i++ {
		seq.Raw = append(seq.Raw, FrameInput{
			Seq:    uint32(i + 1),
			Time:   base + int64(i)*1000,
			Path:   fmt.Sprintf("/disk/%s/raw-%05d.fits", cam, i),
			Size:   int64(4000 + i),
			SHA256: shaHex(i + 100),
		})
	}
	reg := BatchRegistration{BatchID: batch, Committer: committer, Sequences: []CameraSequence{seq}}
	r, err := db.RegisterBatch(reg)
	if err != nil {
		t.Fatalf("seedBatch %s: %v", batch, err)
	}
	if err := db.VerifyReceipt(r); err != nil {
		t.Fatalf("VerifyReceipt seed: %v", err)
	}
	hv := db.OpenHeadView()
	defer hv.Close()
	frs, err := hv.AllFrames(Query{Camera: cam, Kind: FrameRaw, PageSize: 100000})
	if err != nil {
		t.Fatalf("seedBatch collect ids: %v", err)
	}
	ids := make([]FrameID, len(frs))
	for i, f := range frs {
		ids[i] = f.Frame.ID
	}
	return r, ids
}

// collectRawIDs returns raw frame ids for a camera through a view.
func collectRawIDs(t *testing.T, v *View, cam CameraID) []FrameID {
	t.Helper()
	frs, err := v.AllFrames(Query{Camera: cam, Kind: FrameRaw, PageSize: 100000})
	if err != nil {
		t.Fatalf("collectRawIDs: %v", err)
	}
	ids := make([]FrameID, len(frs))
	for i, f := range frs {
		ids[i] = f.Frame.ID
	}
	return ids
}

// assertViewBindings pages through a view with the given page size and asserts
// every raw frame is bound to wantCal and that pages form a gapless ordered
// traversal. It returns the ordered frame ids.
func assertViewBindings(t *testing.T, v *View, cam CameraID, pageSize int, wantCal uint64) []FrameResult {
	t.Helper()
	q := Query{Camera: cam, Kind: FrameRaw, PageSize: pageSize}
	var all []FrameResult
	var cursor string
	seen := map[FrameID]bool{}
	var lastTime int64 = -1
	for {
		q.Cursor = cursor
		page, err := v.Query(q)
		if err != nil {
			t.Fatalf("Query: %v", err)
		}
		for _, it := range page.Items {
			if seen[it.Frame.ID] {
				t.Fatalf("duplicate frame %s in pagination", it.Frame.ID)
			}
			seen[it.Frame.ID] = true
			if it.Frame.Time < lastTime {
				t.Fatalf("time order broken at %s", it.Frame.ID)
			}
			lastTime = it.Frame.Time
			if it.CalID != wantCal {
				t.Fatalf("frame %s cal=%d want %d (rv=%d)", it.Frame.ID, it.CalID, wantCal, v.RV().ID)
			}
			if it.Cal == nil || it.Cal.ID != wantCal {
				t.Fatalf("frame %s missing cal record %d", it.Frame.ID, wantCal)
			}
			all = append(all, it)
		}
		if page.NextCursor == "" {
			break
		}
		cursor = page.NextCursor
	}
	return all
}

func waitGC(t *testing.T, db *DB) {
	t.Helper()
	done := make(chan struct{})
	go func() { _, _ = db.GC(context.Background()); close(done) }()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("GC hung")
	}
}
