package exportx_test

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"weighbatch/internal/exportx"
	"weighbatch/internal/manifest"
	"weighbatch/internal/model"
)

func sampleManifest(t *testing.T) *model.Manifest {
	t.Helper()
	b := &model.Batch{ID: "B-EXP", Name: "导出批次", Unit: "g", Generation: 1, Status: model.StatusSealed, CycleID: "RW-1"}
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	rs := []*model.Reading{
		{ID: "R-000001", Seq: 1, BatchID: "B-EXP", SampleID: "S1", Value: 10.0, Unit: "g", Kind: model.KindNormal, Generation: 0, TakenAt: now, CreatedAt: now},
		{ID: "R-000002", Seq: 2, BatchID: "B-EXP", SampleID: "S2", Value: 20.0, Unit: "g", Kind: model.KindNormal, Generation: 0, TakenAt: now, CreatedAt: now},
		{ID: "R-000003", Seq: 3, BatchID: "B-EXP", SampleID: "S1", Value: 10.5, Unit: "g", Kind: model.KindRetest, Generation: 1, CycleID: "RW-1", TakenAt: now.Add(time.Hour), CreatedAt: now.Add(time.Hour)},
	}
	m, err := manifest.Build(manifest.BuildInput{
		Batch: b, Version: 2, SealKey: "k2", SealedAt: now.Add(2 * time.Hour),
		Readings: rs, Adoption: map[string]int{"R-000001": 1, "R-000002": 1}, PrevVersion: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestJSONBundleConsistency(t *testing.T) {
	m := sampleManifest(t)
	var buf bytes.Buffer
	if err := exportx.WriteJSON(m, &buf); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(buf.String(), `"version": 2`) {
		t.Fatal("bundle missing version stamps")
	}
	res, err := exportx.VerifyBundle(bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK {
		t.Fatalf("verify failed: %+v", res.Errors)
	}
	if res.BatchID != "B-EXP" || res.Version != 2 || res.ItemCount != 2 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if !res.DetailHashOK || !res.SummaryHashOK {
		t.Fatal("hashes should match")
	}
}

func TestVerifyDetectsVersionMixing(t *testing.T) {
	m := sampleManifest(t)
	var buf bytes.Buffer
	if err := exportx.WriteJSON(m, &buf); err != nil {
		t.Fatal(err)
	}
	// 篡改汇总版号模拟"旧清单与新数据串在一起"。
	oldBlock := []byte("\"summary\": {\n    \"batch_id\": \"B-EXP\",\n    \"version\": 2,")
	newBlock := []byte("\"summary\": {\n    \"batch_id\": \"B-EXP\",\n    \"version\": 9,")
	tampered := bytes.Replace(buf.Bytes(), oldBlock, newBlock, 1)
	if bytes.Equal(tampered, buf.Bytes()) {
		t.Skip("pattern not replaced (formatting)")
	}
	res, err := exportx.VerifyBundle(bytes.NewReader(tampered))
	if err != nil {
		t.Fatal(err)
	}
	if res.OK {
		t.Fatal("tampered cross-version bundle must fail verification")
	}
	found := false
	for _, e := range res.Errors {
		if strings.Contains(e, "版号") {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected version mismatch error, got %v", res.Errors)
	}
}

func TestCSVExports(t *testing.T) {
	m := sampleManifest(t)
	var details, ledger bytes.Buffer
	if err := exportx.WriteDetailsCSV(m, &details); err != nil {
		t.Fatal(err)
	}
	if err := exportx.WriteLedgerCSV(m, &ledger); err != nil {
		t.Fatal(err)
	}
	d := details.String()
	if !strings.HasPrefix(d, "batch_id,version,version_label,sample_id") {
		t.Fatalf("details header wrong: %q", d[:80])
	}
	if !strings.Contains(d, "B-EXP,2,V0002,S1,10.5,g,R-000003,retest,1,RW-1") {
		t.Fatalf("details row missing effective attribution:\n%s", d)
	}
	if !strings.Contains(d, "R-000001|R-000003") {
		t.Fatalf("chain ids missing:\n%s", d)
	}
	l := ledger.String()
	if !strings.HasPrefix(l, "batch_id,version,reading_id,seq") {
		t.Fatalf("ledger header wrong: %q", l[:80])
	}
	// 台账三条称量都在, 且 S1 旧读数角色为 superseded、新复测为 effective。
	if strings.Count(l, "\n") != 4 { // 表头 + 3 行
		t.Fatalf("ledger rows=%d", strings.Count(l, "\n"))
	}
	if !strings.Contains(l, "R-000001,1,S1,10,g,normal,0,,,") ||
		!strings.Contains(l, "1,superseded,") {
		t.Fatalf("old reading role wrong:\n%s", l)
	}
	if !strings.Contains(l, "R-000003,3,S1,10.5,g,retest,1,RW-1,") ||
		!strings.Contains(l, "2,effective,") {
		t.Fatalf("new retest role wrong:\n%s", l)
	}
}

func TestWriteBundleDir(t *testing.T) {
	m := sampleManifest(t)
	dir := filepath.Join(t.TempDir(), "bundle")
	if err := exportx.WriteBundleDir(dir, m); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"header.json", "details.json", "summary.json", "details.csv", "weighings.csv", "bundle.json", "SHA256SUMS"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Fatalf("missing bundle file %s: %v", name, err)
		}
	}
	sums, err := os.ReadFile(filepath.Join(dir, "SHA256SUMS"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(sums), "bundle.json") || !strings.Contains(string(sums), "details.csv") {
		t.Fatalf("SHA256SUMS incomplete:\n%s", sums)
	}
	bundleBytes, err := os.ReadFile(filepath.Join(dir, "bundle.json"))
	if err != nil {
		t.Fatal(err)
	}
	res, err := exportx.VerifyBundle(bytes.NewReader(bundleBytes))
	if err != nil || !res.OK {
		t.Fatalf("bundled bundle.json verify: %v %+v", err, res)
	}
}
