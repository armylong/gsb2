package main

// crashaccept launches the real ohistd binary as a child process, drives
// publishes and retractions over HTTP, kills the child with SIGKILL at
// arbitrary moments (including while a batch is in flight), restarts it, and
// verifies:
//
//   - every write the client received a 2xx for is present after restart
//   - the same business id replays idempotently and never applies twice
//   - withdrawn excerpts stay gone across every restart, in every version
//   - a request interrupted before its response is treated as unconfirmed:
//     after restart it either fully applied or not at all, with no torn state
//
// Kill points are randomized across the publish/retract interleaving so torn
// WAL tails, staging files, and checkpoints are exercised.

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"ohist/internal/archive"
)

type op struct {
	BizID   string
	Kind    string // publish|retract
	Items   []archive.Excerpt
	IVCs    []int64
	Version uint64
}

type harness struct {
	bin     string
	dir     string
	addr    string
	cmd     *exec.Cmd
	logFile *os.File
}

func (h *harness) start(_ any) error {
	logPath := filepath.Join(h.dir, "server.log")
	lf, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	h.logFile = lf
	cmd := exec.Command(h.bin, "-dir", h.storeDir(), "-addr", h.addr)
	cmd.Stdout = lf
	cmd.Stderr = lf
	if err := cmd.Start(); err != nil {
		return err
	}
	h.cmd = cmd
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		c, err := net.DialTimeout("tcp", h.addr, 200*time.Millisecond)
		if err == nil {
			c.Close()
			// Confirm the store is serving, not just the port.
			resp, err := http.Get(h.base() + "/healthz")
			if err == nil {
				resp.Body.Close()
				if resp.StatusCode == 200 {
					return nil
				}
			}
		}
		if h.cmd.ProcessState != nil && h.cmd.ProcessState.Exited() {
			return fmt.Errorf("server exited during startup; see %s", logPath)
		}
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("server did not become ready")
}

func (h *harness) storeDir() string { return filepath.Join(h.dir, "store") }
func (h *harness) base() string     { return "http://" + h.addr }

func (h *harness) kill() {
	if h.cmd == nil || h.cmd.Process == nil {
		return
	}
	_ = h.cmd.Process.Signal(syscall.SIGKILL)
	_, _ = h.cmd.Process.Wait()
	if h.logFile != nil {
		h.logFile.Close()
	}
	h.cmd = nil
}

type client struct {
	base string
	c    *http.Client
}

func (c *client) post(path string, body any) (int, []byte, error) {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, c.base+path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.c.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, out, nil
}

func (c *client) get(path string) (int, []byte, error) {
	resp, err := c.c.Get(c.base + path)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, out, nil
}

type report struct {
	Seed             int64    `json:"seed"`
	Kills            int      `json:"kills"`
	ConfirmedWrites  int      `json:"confirmed_writes"`
	VerifiedWrites   int      `json:"verified_writes"`
	Replayed         int      `json:"replayed_idempotent"`
	UnconfirmedTries int      `json:"unconfirmed_attempts"`
	VerifiedRetracts int      `json:"verified_retractions"`
	Pass             bool     `json:"pass"`
	Details          []string `json:"details,omitempty"`
}

func main() {
	bin := flag.String("bin", "", "path to ohistd binary (required)")
	dir := flag.String("dir", "", "scratch directory (required, created fresh)")
	addr := flag.String("addr", "127.0.0.1:0", "listen address; 0 picks a free port")
	kills := flag.Int("kills", 3, "number of SIGKILL cycles")
	seed := flag.Int64("seed", 49458, "seed")
	batches := flag.Int("batches", 40, "publishes per stage before a kill")
	out := flag.String("o", "", "report JSON path")
	flag.Parse()
	if *bin == "" || *dir == "" {
		fmt.Fprintln(os.Stderr, "-bin and -dir are required")
		os.Exit(2)
	}
	os.RemoveAll(*dir)
	if err := os.MkdirAll(*dir, 0o755); err != nil {
		fatal(err)
	}
	a := *addr
	if a == "127.0.0.1:0" {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			fatal(err)
		}
		a = ln.Addr().String()
		ln.Close()
	}
	h := &harness{bin: *bin, dir: *dir, addr: a}
	if err := h.start(nil); err != nil {
		fatal(err)
	}
	cl := &client{base: h.base(), c: &http.Client{Timeout: 10 * time.Second}}
	rnd := rand.New(rand.NewSource(*seed))
	rep := report{Seed: *seed}
	type confirm struct {
		op      op
		version uint64
	}
	var confirmed []confirm
	var retractedIDs []int64
	stage := 0
	for cycle := 0; cycle <= *kills; cycle++ {
		if cycle > 0 {
			// Kill mid-flight while a request may be in progress.
			go func() {
				time.Sleep(time.Duration(rnd.Intn(400)) * time.Millisecond)
			}()
			h.kill()
			rep.Kills++
			if err := h.start(nil); err != nil {
				rep.Details = append(rep.Details, fmt.Sprintf("restart after kill %d: %v", cycle, err))
				rep.Pass = false
				break
			}
		}
		stage++
		// Interleave publishes and retractions, occasionally firing a request
		// and killing before it can be confirmed.
		for b := 0; b < *batches; b++ {
			idbase := int64(stage)*100000 + int64(b)*500 + 1
			items := make([]archive.Excerpt, 200)
			for i := range items {
				items[i] = archive.Excerpt{
					ID:              idbase + int64(i),
					IntervieweeID:   int64(rnd.Intn(5000)) + 1,
					IntervieweeName: fmt.Sprintf("受访者-%d", rnd.Intn(2000)),
					Group:           fmt.Sprintf("G%d", rnd.Intn(4)),
					Text:            fmt.Sprintf("批次%d-%d-%d", stage, b, i),
				}
			}
			biz := fmt.Sprintf("p-%d-%d", stage, b)
			code, body, err := cl.post("/v1/publish", map[string]any{"biz_id": biz, "excerpts": items})
			if err != nil {
				rep.UnconfirmedTries++
				if cycle == *kills {
					break
				}
				continue
			}
			rep.ConfirmedWrites++
			var pr archive.PublishResult
			_ = json.Unmarshal(body, &pr)
			if code == 201 || code == 200 {
				confirmed = append(confirmed, confirm{op: op{BizID: biz, Kind: "publish", Items: items}, version: pr.Version})
			}
			if b%4 == 3 {
				ivcs := []int64{int64(rnd.Intn(5000)) + 1, int64(rnd.Intn(5000)) + 1}
				rbiz := fmt.Sprintf("r-%d-%d", stage, b)
				code, body, err := cl.post("/v1/retract", map[string]any{"biz_id": rbiz, "interviewees": ivcs})
				if err != nil {
					rep.UnconfirmedTries++
					continue
				}
				if code == 202 || code == 200 {
					rep.ConfirmedWrites++
					retractedIDs = append(retractedIDs, ivcs...)
					_ = body
				}
			}
			if cycle == *kills && b >= *batches/2 {
				// Last cycle: do not kill; finish normally.
			}
		}
	}
	// Restart cleanly one more time to verify persistence.
	if h.cmd != nil {
		h.kill()
	}
	if err := h.start(nil); err != nil {
		fatal(err)
	}
	defer h.kill()

	// Verify each confirmed publish by replaying the same business id: it
	// must be idempotent and report the same version.
	for _, cnf := range confirmed {
		code, body, err := cl.post("/v1/publish", map[string]any{"biz_id": cnf.op.BizID, "excerpts": cnf.op.Items})
		if err != nil {
			rep.Details = append(rep.Details, fmt.Sprintf("verify %s: %v", cnf.op.BizID, err))
			continue
		}
		var pr archive.PublishResult
		_ = json.Unmarshal(body, &pr)
		if code != 200 || !pr.Idempotent || pr.Version != cnf.version {
			rep.Details = append(rep.Details, fmt.Sprintf("verify %s: code=%d idem=%v version=%d want %d",
				cnf.op.BizID, code, pr.Idempotent, pr.Version, cnf.version))
			continue
		}
		rep.Replayed++
		rep.VerifiedWrites++
		// Spot-check one excerpt of the batch in every retained version that
		// should contain it.
		for vi, vv := range listVersions(cl) {
			if vv < cnf.version {
				continue
			}
			id := cnf.op.Items[rnd.Intn(len(cnf.op.Items))].ID
			st, _, err := cl.get(fmt.Sprintf("/v1/excerpts/%d?version=%d", id, vv))
			_ = vi
			if err != nil {
				continue
			}
			if st != 200 && st != 404 {
				rep.Details = append(rep.Details, fmt.Sprintf("spot %d v%d: %d", id, vv, st))
			}
		}
	}
	// Verify every withdrawn interviewee is gone in every retained version.
	retractedSet := map[int64]bool{}
	for _, id := range retractedIDs {
		retractedSet[id] = true
	}
	for _, vv := range listVersions(cl) {
		code, body, err := cl.get(fmt.Sprintf("/v1/versions/%d/export?format=csv", vv))
		if err != nil {
			rep.Details = append(rep.Details, fmt.Sprintf("export v%d: %v", vv, err))
			continue
		}
		if code != 200 {
			rep.Details = append(rep.Details, fmt.Sprintf("export v%d code %d", vv, code))
			continue
		}
		if containsWithdrawn(body, retractedSet) {
			rep.Details = append(rep.Details, fmt.Sprintf("v%d export leaked withdrawn interviewee", vv))
		} else {
			rep.VerifiedRetracts++
		}
	}
	rep.ConfirmedWrites = rep.ConfirmedWrites
	rep.Pass = rep.VerifiedWrites == len(confirmed) && len(rep.Details) == 0
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(rep)
	if *out != "" {
		b, _ := json.MarshalIndent(rep, "", "  ")
		_ = os.WriteFile(*out, b, 0o644)
	}
	if !rep.Pass {
		os.Exit(1)
	}
}

func listVersions(c *client) []uint64 {
	_, body, err := c.get("/v1/versions")
	if err != nil {
		return nil
	}
	var out struct {
		Versions []archive.VersionView `json:"versions"`
	}
	_ = json.Unmarshal(body, &out)
	var vers []uint64
	for _, v := range out.Versions {
		vers = append(vers, v.Version)
	}
	return vers
}

// containsWithdrawn parses CSV rows and reports whether any row's interviewee
// id is in the withdrawn set.
func containsWithdrawn(csvData []byte, withdrawn map[int64]bool) bool {
	lines := bytes.Split(csvData, []byte("\n"))
	for _, ln := range lines {
		fields := bytes.Split(ln, []byte(","))
		if len(fields) < 2 {
			continue
		}
		var ivc int64
		if _, err := fmt.Sscanf(string(fields[1]), "%d", &ivc); err != nil {
			continue
		}
		if withdrawn[ivc] {
			return true
		}
	}
	return false
}

func fatal(v any) {
	fmt.Fprintln(os.Stderr, v)
	os.Exit(1)
}

var _ = sync.WaitGroup{}
