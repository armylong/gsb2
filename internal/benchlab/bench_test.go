package benchlab_test

import (
	"os"
	"path/filepath"
	"testing"

	"weighbatch/internal/benchlab"
)

// TestRunSmallScale 验证规模实验管线本身(播种/计时/正确性/记录写出)。
// 百万级正式记录由 `wb bench-preview` 产生并保存在 records/ 下。
func TestRunSmallScale(t *testing.T) {
	dir := t.TempDir()
	jsonPath := filepath.Join(dir, "report.json")
	mdPath := filepath.Join(dir, "report.md")
	rep, err := benchlab.Run(benchlab.Config{
		DataDir:       filepath.Join(dir, "data"),
		TotalReadings: 4000,
		TargetRows:    200,
		Limit:         200,
		Unrelated:     []int{2, 5},
		Iters:         7,
		Warmup:        2,
		OutJSON:       jsonPath,
		OutMD:         mdPath,
	})
	if err != nil {
		t.Fatalf("benchlab run: %v", err)
	}
	if len(rep.Results) != 2 {
		t.Fatalf("results=%d want 2", len(rep.Results))
	}
	for _, r := range rep.Results {
		if !r.Correctness.OK {
			t.Fatalf("K=%d correctness failed: %+v checks=%v", r.UnrelatedBatches, r.Correctness, r.Correctness.Checks)
		}
		if r.Indexed.MedianNS <= 0 {
			t.Fatalf("K=%d missing timing", r.UnrelatedBatches)
		}
	}
	for _, p := range []string{jsonPath, mdPath} {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatalf("record file %s: %v", p, err)
		}
		if len(b) == 0 {
			t.Fatalf("record file %s empty", p)
		}
	}
}
