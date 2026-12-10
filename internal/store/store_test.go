package store_test

import (
	"bytes"
	"fmt"
	"sync"
	"testing"

	"weighbatch/internal/exportx"
	"weighbatch/internal/model"
	"weighbatch/internal/store"
)

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(store.Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func addNormal(t *testing.T, st *store.Store, batch, sample string, value float64, op string) {
	t.Helper()
	if _, err := st.AddReading(store.AddReadingInput{BatchID: batch, ReadingInput: store.ReadingInput{
		SampleID: sample, Value: value, Operator: op,
	}}); err != nil {
		t.Fatalf("add normal %s/%s: %v", batch, sample, err)
	}
}

func addRetest(t *testing.T, st *store.Store, batch, sample string, value float64) {
	t.Helper()
	if _, err := st.AddRetest(batch, store.ReadingInput{SampleID: sample, Value: value, Operator: "复测员"}); err != nil {
		t.Fatalf("add retest %s/%s: %v", batch, sample, err)
	}
}

func itemValue(m *model.Manifest, sample string) (model.VersionItem, bool) {
	for _, it := range m.Details {
		if it.SampleID == sample {
			return it, true
		}
	}
	return model.VersionItem{}, false
}

func assertBundleConsistent(t *testing.T, m *model.Manifest, batch string, version int) {
	t.Helper()
	var buf bytes.Buffer
	if err := exportx.WriteJSON(m, &buf); err != nil {
		t.Fatalf("write json: %v", err)
	}
	res, err := exportx.VerifyBundle(bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatalf("verify bundle: %v", err)
	}
	if !res.OK || res.BatchID != batch || res.Version != version {
		t.Fatalf("bundle inconsistent: %+v errors=%v", res, res.Errors)
	}
}

// TestLifecycleReworkAndVersionSemantics 覆盖要求 1、2 的核心业务不变量。
func TestLifecycleReworkAndVersionSemantics(t *testing.T) {
	st := openTestStore(t)
	const B = "B-LIFE"

	if _, created, err := st.CreateBatch(store.CreateBatchInput{ID: B, Name: "生命周期批次", Unit: "g"}); err != nil || !created {
		t.Fatalf("create batch created=%v err=%v", created, err)
	}
	// 同编号重复创建幂等。
	if _, created2, err := st.CreateBatch(store.CreateBatchInput{ID: B, Name: "别的名字"}); err != nil || created2 {
		t.Fatalf("duplicate create must be idempotent: created=%v err=%v", created2, err)
	}

	addNormal(t, st, B, "S-A", 10.002, "张工")
	addNormal(t, st, B, "S-B", 20.015, "张工")
	addNormal(t, st, B, "S-C", 30.008, "张工")

	// 状态守卫: 未返工时不能加复测。
	if _, err := st.AddRetest(B, store.ReadingInput{SampleID: "S-A", Value: 1}); err == nil {
		t.Fatal("retest before rework must be rejected")
	}

	r1, err := st.SealBatch(B, "key-v1")
	if err != nil {
		t.Fatal(err)
	}
	v1 := r1.Manifest
	if r1.Reused || v1.Header.Version != 1 {
		t.Fatalf("first seal: reused=%v version=%d", r1.Reused, v1.Header.Version)
	}
	if len(v1.Details) != 3 {
		t.Fatalf("v1 details=%d want 3", len(v1.Details))
	}
	if it, ok := itemValue(v1, "S-B"); !ok || it.Value != 20.015 {
		t.Fatalf("v1 S-B wrong: %+v ok=%v", it, ok)
	}
	assertBundleConsistent(t, v1, B, 1)

	// 重试: 同 key / 裸重试都不得递增版号。
	r1k, err := st.SealBatch(B, "key-v1")
	if err != nil || !r1k.Reused || r1k.Manifest.Header.Version != 1 {
		t.Fatalf("same-key retry: %+v err=%v", r1k, err)
	}
	r1bare, err := st.SealBatch(B, "")
	if err != nil || !r1bare.Reused || r1bare.Manifest.Header.Version != 1 {
		t.Fatalf("bare retry: %+v err=%v", r1bare, err)
	}
	vs, _ := st.Versions(B)
	if len(vs) != 1 {
		t.Fatalf("versions after retries=%d want 1", len(vs))
	}

	// 已封存状态不能继续加普通读数。
	if _, err := st.AddReading(store.AddReadingInput{BatchID: B, ReadingInput: store.ReadingInput{SampleID: "S-D", Value: 1}}); err == nil {
		t.Fatal("add normal to sealed batch must be rejected")
	}

	// 返工。
	rw, err := st.StartRework(B, store.ReworkInput{FromVersion: 1, Reason: "S-B 偏差"})
	if err != nil {
		t.Fatal(err)
	}
	if rw.Status != model.StatusRework || rw.CycleID != "RW-1" || rw.ReworkFromVer != 1 {
		t.Fatalf("rework state wrong: %+v", rw)
	}
	// 返工期间旧版仍可完整读取。
	v1Still, err := st.Manifest(B, 1)
	if err != nil {
		t.Fatalf("read old version during rework: %v", err)
	}
	if it, _ := itemValue(v1Still, "S-B"); it.Value != 20.015 || len(v1Still.Details) != 3 {
		t.Fatal("old v1 mutated during rework")
	}

	// 同一 S-B 返工称重两次, S-A 复测一次; S-C 不动。
	addRetest(t, st, B, "S-B", 20.480)
	addRetest(t, st, B, "S-B", 20.512)
	addRetest(t, st, B, "S-A", 10.010)

	r2, err := st.SealBatch(B, "key-v2")
	if err != nil {
		t.Fatal(err)
	}
	v2 := r2.Manifest
	if r2.Reused || v2.Header.Version != 2 || v2.Header.PrevVersion != 1 {
		t.Fatalf("second seal wrong: %+v", r2)
	}
	// 最终版每样品恰好一次。
	if len(v2.Details) != 3 {
		t.Fatalf("v2 details=%d want exactly 3 samples", len(v2.Details))
	}
	seen := map[string]int{}
	for _, it := range v2.Details {
		seen[it.SampleID]++
	}
	for s, n := range seen {
		if n != 1 {
			t.Fatalf("sample %s appears %d times in final version", s, n)
		}
	}
	if it, _ := itemValue(v2, "S-A"); it.Value != 10.010 || it.Effective.Kind != model.KindRetest || it.Effective.OriginVersion != 0 {
		t.Fatalf("S-A should use new retest: %+v", it.Effective)
	}
	if it, _ := itemValue(v2, "S-B"); it.Value != 20.512 || len(it.Chain) != 3 || it.Effective.ReadingID != it.Chain[2].ReadingID {
		t.Fatalf("S-B should use latest retest with full chain: %+v chain=%d", it.Effective, len(it.Chain))
	}
	if it, _ := itemValue(v2, "S-C"); it.Value != 30.008 || it.Effective.Kind != model.KindNormal || it.Effective.OriginVersion != 1 {
		t.Fatalf("S-C should carry v1 reading with origin v1: %+v", it.Effective)
	}
	// 台账包含全部 6 条称量, 且归属角色正确。
	if len(v2.Weighings) != 6 {
		t.Fatalf("ledger rows=%d want 6", len(v2.Weighings))
	}
	roles := map[string]int{}
	for _, w := range v2.Weighings {
		roles[w.Role]++
	}
	if roles["effective"] != 2 { // S-A 新复测、S-B 最新复测
		t.Fatalf("effective roles=%d want 2 (roles=%v)", roles["effective"], roles)
	}
	if roles["carried"] != 1 { // S-C 沿用 v1
		t.Fatalf("carried roles=%d want 1 (roles=%v)", roles["carried"], roles)
	}
	assertBundleConsistent(t, v2, B, 2)

	// 再封存同一轮仍是幂等 V2。
	r2Retry, err := st.SealBatch(B, "key-v2")
	if err != nil || !r2Retry.Reused || r2Retry.Manifest.Header.Version != 2 {
		t.Fatalf("v2 retry: %+v err=%v", r2Retry, err)
	}
	vs, _ = st.Versions(B)
	if len(vs) != 2 {
		t.Fatalf("versions=%d want 2", len(vs))
	}

	// 归属预览: 6 条全部带归属状态。
	rows, total, err := st.PreviewReadings(B, 200, 0)
	if err != nil || total != 6 || len(rows) != 6 {
		t.Fatalf("preview total=%d rows=%d err=%v", total, len(rows), err)
	}
	for _, r := range rows {
		if r.AttributionState == "" {
			t.Fatalf("missing attribution for %s", r.Reading.ID)
		}
	}
}

// TestPersistenceReopen 关闭重开后事件重放、清单校验与全部语义保持。
func TestPersistenceReopen(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(store.Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	const B = "B-PERSIST"
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: B}); err != nil {
		t.Fatal(err)
	}
	addNormal(t, st, B, "S1", 1.5, "op")
	addNormal(t, st, B, "S2", 2.5, "op")
	if _, err := st.SealBatch(B, "k1"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.StartRework(B, store.ReworkInput{}); err != nil {
		t.Fatal(err)
	}
	addRetest(t, st, B, "S1", 1.9)
	if _, err := st.SealBatch(B, "k2"); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	st2, err := store.Open(store.Options{Dir: dir})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	rep, err := st2.Verify()
	if err != nil {
		t.Fatal(err)
	}
	if !rep.OK {
		t.Fatalf("verify after reopen failed: %+v", rep.Issues)
	}
	if rep.Batches != 1 || rep.Readings != 3 || rep.SealedVersions != 2 {
		t.Fatalf("counts after reopen: %+v", rep)
	}
	v2, err := st2.Manifest(B, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(v2.Details) != 2 {
		t.Fatalf("v2 samples=%d want 2", len(v2.Details))
	}
	if it, _ := itemValue(v2, "S1"); it.Value != 1.9 {
		t.Fatalf("S1 after reopen=%v", it.Value)
	}
	v1, err := st2.Manifest(B, 1)
	if err != nil {
		t.Fatal(err)
	}
	if it, _ := itemValue(v1, "S1"); it.Value != 1.5 {
		t.Fatalf("v1 S1 after reopen=%v must stay frozen", it.Value)
	}
}

// TestConcurrentExportWhileWrites 要求 3: 持续写入时导出旧版, 每份导出三段同版号。
func TestConcurrentExportWhileWrites(t *testing.T) {
	st := openTestStore(t)
	const B = "B-CONC-EXPORT"
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: B}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		addNormal(t, st, B, fmt.Sprintf("S%d", i), float64(i+1), "op")
	}
	if _, err := st.SealBatch(B, "v1key"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.StartRework(B, store.ReworkInput{Reason: "并发"}); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	var mu sync.Mutex
	var failures []string
	recordFail := func(format string, args ...any) {
		mu.Lock()
		failures = append(failures, fmt.Sprintf(format, args...))
		mu.Unlock()
	}

	// 写入者: 8 个协程持续追加复测。
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				if _, err := st.AddRetest(B, store.ReadingInput{
					SampleID: fmt.Sprintf("S%d", i%6), Value: float64(100 + g*100 + i), Operator: "w",
				}); err != nil {
					recordFail("writer: %v", err)
					return
				}
			}
		}(g)
	}
	// 导出者: 8 个协程反复导出不可变 V1 并校验。
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 25; i++ {
				m, err := st.Manifest(B, 1)
				if err != nil {
					recordFail("manifest: %v", err)
					return
				}
				var buf bytes.Buffer
				if err := exportx.WriteJSON(m, &buf); err != nil {
					recordFail("write: %v", err)
					return
				}
				res, err := exportx.VerifyBundle(bytes.NewReader(buf.Bytes()))
				if err != nil || !res.OK || res.Version != 1 || res.BatchID != B || res.ItemCount != 6 {
					recordFail("export mismatch: err=%v res=%+v", err, res)
					return
				}
			}
		}()
	}
	wg.Wait()
	if len(failures) > 0 {
		t.Fatalf("concurrency failures: %v", failures[:min(5, len(failures))])
	}
	// 写入结束后再封存 V2, 每样品恰好一次。
	r2, err := st.SealBatch(B, "v2key")
	if err != nil {
		t.Fatal(err)
	}
	if len(r2.Manifest.Details) != 6 {
		t.Fatalf("final v2 details=%d want 6", len(r2.Manifest.Details))
	}
	rep, err := st.Verify()
	if err != nil || !rep.OK {
		t.Fatalf("verify after concurrency: %v %+v", err, rep)
	}
}

// TestConcurrentImportAndSeal 要求 4 的并发交错: 整理旧数据与封存同时进行时
// 不产生损坏/重复, 恢复后所有已确认封存可读。
func TestConcurrentImportAndSeal(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(store.Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const B = "B-RACE-IMPORT"
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: B}); err != nil {
		t.Fatal(err)
	}
	addNormal(t, st, B, "BASE", 1, "op")

	var wg sync.WaitGroup
	var mu sync.Mutex
	var importOK, importRejected int
	var unexpected []string

	// 6 个整理导入协程, 每个单帧导入 300 条旧数据。
	for g := 0; g < 6; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			rows := make([]store.ReadingInput, 0, 300)
			for i := 0; i < 300; i++ {
				rows = append(rows, store.ReadingInput{
					SampleID: fmt.Sprintf("OLD-G%d-S%04d", g, i), Value: float64(g*1000 + i), Operator: "migrate",
				})
			}
			_, n, err := st.ImportReadings(store.ImportInput{BatchID: B, Rows: rows})
			mu.Lock()
			defer mu.Unlock()
			if err == nil && n == 300 {
				importOK += 300
				return
			}
			// 封存先于部分导入完成后, 迟到的导入被状态守卫拒绝是合法行为。
			if err != nil {
				importRejected += 300
				return
			}
			unexpected = append(unexpected, fmt.Sprintf("import g=%d n=%d", g, n))
		}(g)
	}
	// 封存协程与导入并发。
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, err := st.SealBatch(B, "race-seal-1")
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			unexpected = append(unexpected, "seal: "+err.Error())
		}
	}()
	wg.Wait()
	if len(unexpected) > 0 {
		t.Fatalf("unexpected: %v", unexpected)
	}
	if importOK+importRejected != 1800 {
		t.Fatalf("accounting ok=%d rejected=%d", importOK, importRejected)
	}

	// 封存后批次为 sealed; 已确认 V1 必须可读且自洽。
	vs, err := st.Versions(B)
	if err != nil || len(vs) != 1 {
		t.Fatalf("versions=%v err=%v", vs, err)
	}
	m, err := st.Manifest(B, 1)
	if err != nil {
		t.Fatalf("confirmed seal unreadable: %v", err)
	}
	assertBundleConsistent(t, m, B, 1)
	if m.Header.ItemCount != len(m.Details) || m.Summary.SampleCount != len(m.Details) {
		t.Fatal("seal manifest counts inconsistent")
	}

	// 重开恢复: WAL 重放 + 清单校验, 总数与内存一致。
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st2, err := store.Open(store.Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	rep, err := st2.Verify()
	if err != nil || !rep.OK {
		t.Fatalf("recovery verify: %v %+v", err, rep)
	}
	if rep.Readings != 1+importOK {
		t.Fatalf("recovered readings=%d want %d", rep.Readings, 1+importOK)
	}
	m2, err := st2.Manifest(B, 1)
	if err != nil {
		t.Fatal(err)
	}
	if m2.Header.ReadingCount != m.Header.ReadingCount {
		t.Fatal("sealed manifest changed after recovery")
	}
}

// TestPreviewIndexWindowCorrectness 在多批次数据上核对索引预览窗口。
func TestPreviewIndexWindowCorrectness(t *testing.T) {
	st := openTestStore(t)
	const target = "TARGET"
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: target}); err != nil {
		t.Fatal(err)
	}
	const K = 20
	for k := 0; k < K; k++ {
		bid := fmt.Sprintf("U-%03d", k)
		if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: bid}); err != nil {
			t.Fatal(err)
		}
		rows := make([]store.ReadingInput, 0, 200)
		for i := 0; i < 200; i++ {
			rows = append(rows, store.ReadingInput{SampleID: fmt.Sprintf("u%d-%d", k, i), Value: float64(i)})
		}
		if _, _, err := st.ImportReadings(store.ImportInput{BatchID: bid, Rows: rows}); err != nil {
			t.Fatal(err)
		}
	}
	targetRows := make([]store.ReadingInput, 0, 500)
	for i := 0; i < 500; i++ {
		targetRows = append(targetRows, store.ReadingInput{SampleID: fmt.Sprintf("t%d", i%50), Value: float64(i)})
	}
	if _, _, err := st.ImportReadings(store.ImportInput{BatchID: target, Rows: targetRows}); err != nil {
		t.Fatal(err)
	}
	all, err := st.AllReadings(target)
	if err != nil {
		t.Fatal(err)
	}
	rows, total, err := st.PreviewReadings(target, 200, 0)
	if err != nil || total != 500 || len(rows) != 200 {
		t.Fatalf("preview total=%d n=%d err=%v", total, len(rows), err)
	}
	for i := 0; i < 200; i++ {
		if rows[i].Reading.ID != all[i].ID || rows[i].Reading.Seq != int64(i+1) {
			t.Fatalf("window row %d mismatch", i)
		}
		if rows[i].Reading.BatchID != target {
			t.Fatalf("row %d wrong batch attribution", i)
		}
	}
	// 分页第二页。
	page2, _, err := st.PreviewReadings(target, 200, 200)
	if err != nil || len(page2) != 200 || page2[0].Reading.ID != all[200].ID {
		t.Fatalf("page2 wrong: n=%d err=%v", len(page2), err)
	}
	// 无索引基线也必须返回同样的 200 条(对照正确性)。
	scan, scanned := st.ScanPreviewFlat(target, 200)
	if len(scan) != 200 || scanned < 4200 {
		t.Fatalf("scan baseline n=%d scanned=%d", len(scan), scanned)
	}
	for i := 0; i < 200; i++ {
		if scan[i].ID != all[i].ID {
			t.Fatalf("scan row %d mismatch", i)
		}
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
