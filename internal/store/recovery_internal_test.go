package store

import (
	"os"
	"testing"
	"time"

	"weighbatch/internal/manifest"
)

// TestRecoveryOrphanManifest 模拟崩溃在 rename 之后、seal.committed 之前:
// 磁盘上有 v0001.json 但 WAL 没有提交 -> 隔离, 不发布; 批次仍可封存且复用版号 1。
func TestRecoveryOrphanManifest(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	const B = "ORPH"
	if _, _, err := st.CreateBatch(CreateBatchInput{ID: B}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddReading(AddReadingInput{BatchID: B, ReadingInput: ReadingInput{SampleID: "S1", Value: 1}}); err != nil {
		t.Fatal(err)
	}
	// 直接构造并原子落盘一份 V1 清单, 但不写 seal.committed。
	m, err := manifest.Build(manifest.BuildInput{
		Batch: st.batches[B], Version: 1, SealKey: "orphan-key", SealedAt: time.Now(),
		Readings: st.readings[B],
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := writeManifestAtomic(st.ManifestPath(B, 1), m, nil); err != nil {
		t.Fatal(err)
	}
	// 再留一个残留临时文件。
	tmp := st.ManifestPath(B, 2) + ".tmp"
	if err := os.WriteFile(tmp, []byte("{partial"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	st2, err := Open(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	if len(st2.Recovery.QuarantinedManifests) != 1 {
		t.Fatalf("quarantined=%d want 1 (%+v)", len(st2.Recovery.QuarantinedManifests), st2.Recovery.QuarantinedManifests)
	}
	if len(st2.Recovery.RemovedTempFiles) != 1 {
		t.Fatalf("removed temp=%d want 1 (%+v)", len(st2.Recovery.RemovedTempFiles), st2.Recovery.RemovedTempFiles)
	}
	if _, ok := st2.versions[B][1]; ok {
		t.Fatal("orphan manifest must not be published as confirmed version")
	}
	if len(st2.PendingSeals()) != 0 {
		t.Fatal("orphan without begin must not leave pending intent")
	}
	// 未确认批次可以继续收集/封存; 版号仍是 1(没有任何已确认版)。
	res, err := st2.SealBatch(B, "")
	if err != nil {
		t.Fatalf("seal after orphan recovery: %v", err)
	}
	if res.Manifest.Header.Version != 1 {
		t.Fatalf("version=%d want 1", res.Manifest.Header.Version)
	}
	vs, _ := st2.Versions(B)
	if len(vs) != 1 || vs[0].Version != 1 {
		t.Fatalf("versions=%+v want exactly [1]", vs)
	}
}

// TestRecoveryPendingBeginReuse 模拟崩溃在 seal.begin 之后: 重开后重试复用原版号与 key。
func TestRecoveryPendingBeginReuse(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	const B = "PEND"
	if _, _, err := st.CreateBatch(CreateBatchInput{ID: B}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddReading(AddReadingInput{BatchID: B, ReadingInput: ReadingInput{SampleID: "S1", Value: 7}}); err != nil {
		t.Fatal(err)
	}
	begin := sealBeginEvent{BatchID: B, Key: "pend-key", Version: 1, Generation: 0, At: time.Now()}
	if err := st.w.Append(EvSealBegin, begin, true); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	st2, err := Open(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	ps := st2.PendingSeals()
	if len(ps) != 1 || ps[0].Version != 1 || ps[0].Key != "pend-key" {
		t.Fatalf("pending=%+v", ps)
	}
	// 裸重试(不带 key)应采纳遗留意图并复用 V1。
	res, err := st2.SealBatch(B, "")
	if err != nil {
		t.Fatal(err)
	}
	if !res.Reused || res.Manifest.Header.Version != 1 || res.Manifest.Header.SealKey != "pend-key" {
		t.Fatalf("resume result=%+v", res)
	}
	// 再用同一 key 重试仍是幂等 V1。
	res2, err := st2.SealBatch(B, "pend-key")
	if err != nil || !res2.Reused || res2.Manifest.Header.Version != 1 {
		t.Fatalf("same-key retry after resume: %+v err=%v", res2, err)
	}
	vs, _ := st2.Versions(B)
	if len(vs) != 1 {
		t.Fatalf("versions=%d want 1", len(vs))
	}
}

// TestRecoveryTornWALTail 模拟断电留下半帧: 截断后既有读数完整, 存储可继续使用。
func TestRecoveryTornWALTail(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	const B = "TORN"
	if _, _, err := st.CreateBatch(CreateBatchInput{ID: B}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4; i++ {
		if _, err := st.AddReading(AddReadingInput{BatchID: B, ReadingInput: ReadingInput{
			SampleID: "S", Value: float64(i),
		}}); err != nil {
			t.Fatal(err)
		}
	}
	wp := st.WALPath()
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(wp, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	garbage := []byte{0x00, 0x00, 0x10, 0x00, 0x01, 0x02, 0x03, 0x04, 'b', 'a', 'd'}
	if _, err := f.Write(garbage); err != nil {
		t.Fatal(err)
	}
	_ = f.Sync()
	_ = f.Close()

	st2, err := Open(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	if !st2.Recovery.TruncatedTornTail || st2.Recovery.TornBytes != int64(len(garbage)) {
		t.Fatalf("recovery=%+v", st2.Recovery)
	}
	if st2.CountReadings() != 4 {
		t.Fatalf("readings=%d want 4", st2.CountReadings())
	}
	if _, err := st2.SealBatch(B, "k"); err != nil {
		t.Fatalf("seal after torn recovery: %v", err)
	}
	rep, err := st2.Verify()
	if err != nil || !rep.OK {
		t.Fatalf("verify: %v %+v", err, rep)
	}
}

// TestBatchIDPathTraversalRejected 确保批次编号不能逃逸数据目录。
func TestBatchIDPathTraversalRejected(t *testing.T) {
	st := openInternal(t)
	for _, bad := range []string{"../evil", "a/b", "..", "a\x00b", ""} {
		if _, _, err := st.CreateBatch(CreateBatchInput{ID: bad}); err == nil {
			t.Fatalf("batch id %q should be rejected", bad)
		}
	}
}

func openInternal(t *testing.T) *Store {
	t.Helper()
	st, err := Open(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}
