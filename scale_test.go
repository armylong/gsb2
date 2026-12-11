package filterreg

import (
	"encoding/json"
	"os"
	"strconv"
	"testing"
	"time"
)

// TestHelperScaleSeed is the subprocess entry for the scale seed phase.
func TestHelperScaleSeed(t *testing.T) {
	if os.Getenv("FILTERREG_HELPER") != "ScaleSeed" {
		return
	}
	dir := os.Getenv("FILTERREG_DIR")
	frames, _ := strconv.Atoi(os.Getenv("FILTERREG_SCALE_FRAMES"))
	cams, _ := strconv.Atoi(os.Getenv("FILTERREG_SCALE_CAMERAS"))
	batches, _ := strconv.Atoi(os.Getenv("FILTERREG_SCALE_BATCHES"))
	state, dur, err := SeedScale(ScaleSeedOptions{Dir: dir, Frames: frames, Cameras: cams, Batches: batches})
	if err != nil {
		t.Fatalf("ScaleSeed: %v", err)
	}
	out, _ := json.Marshal(map[string]any{"state": state, "seed_duration": dur.String()})
	os.Stdout.Write(append(out, '\n'))
	os.Exit(0)
}

// TestHelperScaleReopen is the subprocess entry for the reopen/load phase.
func TestHelperScaleReopen(t *testing.T) {
	if os.Getenv("FILTERREG_HELPER") != "ScaleReopen" {
		return
	}
	res, _, err := RunScaleReopen(os.Getenv("FILTERREG_DIR"))
	if err != nil {
		t.Fatalf("RunScaleReopen: %v", err)
	}
	out, _ := json.Marshal(res)
	os.Stdout.Write(append(out, '\n'))
	os.Exit(0)
}

// TestHelperScaleVerify runs the full integrity audit in its own process.
func TestHelperScaleVerify(t *testing.T) {
	if os.Getenv("FILTERREG_HELPER") != "ScaleVerify" {
		return
	}
	rep, err := VerifyScaleStore(os.Getenv("FILTERREG_DIR"))
	if err != nil {
		t.Fatalf("VerifyScaleStore: %v", err)
	}
	out, _ := json.Marshal(map[string]any{
		"problems":        len(rep.Problems),
		"problem_list":    rep.Problems,
		"frames":          rep.Frames,
		"calibrations":    rep.Calibrations,
		"read_versions":   rep.ReadVersions,
		"segments":        rep.Segments,
		"entries_checked": rep.EntriesChecked,
	})
	os.Stdout.Write(append(out, '\n'))
	os.Exit(0)
}

// TestScaleThreeMillion is the requirement-5 gate. It only runs when
// FILTERREG_SCALE=1 is set; the ordinary suite stays fast. The seed and the
// measured reopen run in separate test-binary processes so the RSS figure is
// the fresh reopen process's peak resident set.
func TestScaleThreeMillion(t *testing.T) {
	if os.Getenv("FILTERREG_SCALE") != "1" {
		t.Skip("set FILTERREG_SCALE=1 to run the 3,000,000-frame scale gate")
	}
	dir := os.Getenv("FILTERREG_SCALE_DIR")
	if dir == "" {
		dir = t.TempDir()
	}
	frames := envInt("FILTERREG_SCALE_FRAMES", 3_000_000)
	cams := envInt("FILTERREG_SCALE_CAMERAS", 8)
	batches := envInt("FILTERREG_SCALE_BATCHES", 300)

	t.Logf("seeding %d frame associations across %d cameras / %d batches in %s", frames, cams, batches, dir)
	seedOut, err := runTestHelper(t, "ScaleSeed", dir,
		"FILTERREG_SCALE_FRAMES="+strconv.Itoa(frames),
		"FILTERREG_SCALE_CAMERAS="+strconv.Itoa(cams),
		"FILTERREG_SCALE_BATCHES="+strconv.Itoa(batches),
	)
	if err != nil {
		t.Fatalf("seed helper failed: %v\noutput:\n%s", err, seedOut)
	}
	t.Logf("seed output: %s", lastJSONLine(seedOut))

	reopenOut, err := runTestHelper(t, "ScaleReopen", dir)
	if err != nil {
		t.Fatalf("reopen helper failed: %v\noutput:\n%s", err, reopenOut)
	}
	jsonLine := extractJSONLine(reopenOut, `"open_duration"`)
	var res ScaleReopenResult
	if err := json.Unmarshal([]byte(jsonLine), &res); err != nil {
		t.Fatalf("parse reopen result %q: %v", jsonLine, err)
	}
	t.Logf("reopen Open=%s firstQuery=%s load=%s segments=%d reviewerFrames=%d committerBatches=%d settledRSS=%.1fMiB peakRSS=%.1fMiB heapAlloc=%.1fMiB",
		res.OpenDuration.Round(time.Millisecond),
		res.FirstQueryDuration.Round(time.Millisecond),
		res.LoadDuration.Round(time.Millisecond),
		res.NumSegments, res.ReviewerQueries, res.CommitterBatches,
		float64(res.RSSBytes)/(1<<20), float64(res.PeakRSSBytes)/(1<<20), float64(res.HeapAllocBytes)/(1<<20))

	if res.OpenDuration > 10*time.Second {
		t.Fatalf("reopen recovery %s exceeds 10s budget", res.OpenDuration)
	}
	if res.FirstQueryDuration > 5*time.Second {
		t.Fatalf("first query %s too slow", res.FirstQueryDuration)
	}
	const memBudget = 144 << 20
	if res.RSSBytes > uint64(memBudget) {
		t.Fatalf("peak RSS %.1f MiB exceeds 144 MiB budget", float64(res.RSSBytes)/(1<<20))
	}

	// Full audit runs in a separate process so its scans cannot skew the
	// reopen/RSS measurement.
	verifyOut, err := runTestHelper(t, "ScaleVerify", dir)
	if err != nil {
		t.Fatalf("verify helper failed: %v\noutput:\n%s", err, verifyOut)
	}
	var verifyRes struct {
		Problems       int      `json:"problems"`
		ProblemList    []string `json:"problem_list"`
		Frames         int      `json:"frames"`
		Segments       int      `json:"segments"`
		EntriesChecked uint64   `json:"entries_checked"`
	}
	if err := json.Unmarshal([]byte(extractJSONLine(verifyOut, `"problems"`)), &verifyRes); err != nil {
		t.Fatalf("parse verify result: %v\noutput:\n%s", err, verifyOut)
	}
	t.Logf("verify: segments=%d entries=%d frames=%d problems=%d", verifyRes.Segments, verifyRes.EntriesChecked, verifyRes.Frames, verifyRes.Problems)
	if verifyRes.Problems != 0 {
		t.Fatalf("integrity problems: %v", verifyRes.ProblemList[:minInt(5, len(verifyRes.ProblemList))])
	}
}

func envInt(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func lastJSONLine(out string) string {
	return extractJSONLine(out, "{")
}

// extractJSONLine finds the last line containing marker and starting with '{'.
func extractJSONLine(out, marker string) string {
	var found string
	for _, line := range splitLines(out) {
		trimmed := line
		if len(trimmed) > 0 && trimmed[0] == '{' && contains(trimmed, marker) {
			found = trimmed
		}
	}
	if found != "" {
		return found
	}
	return lastLine(out)
}

func splitLines(s string) []string {
	var lines []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			lines = append(lines, s[start:i])
			start = i + 1
		}
	}
	if start < len(s) {
		lines = append(lines, s[start:])
	}
	return lines
}

func lastLine(s string) string {
	for i := len(s) - 1; i >= 0; i-- {
		if s[i] == '\n' {
			return s[i+1:]
		}
	}
	return s
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && indexByte(s, sub) >= 0
}

func indexByte(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
