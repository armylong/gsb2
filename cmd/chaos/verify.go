package main

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"

	lsm "lsmcf"
)

// specOp is one business mutation recorded inside a chaos batch marker.
// The marker itself lives in the reserved "sys" CF in the SAME atomic batch,
// so the stream of marker specs is exactly the stream of committed batches
// that survived crashes.
type specOp struct {
	CF  string `json:"cf"`
	Key []byte `json:"k"`
	Val []byte `json:"v,omitempty"`
	Del bool   `json:"d,omitempty"`
}

type batchSpec struct {
	Inc uint64   `json:"inc"`
	Bid int64    `json:"bid"`
	Ops []specOp `json:"ops"`
}

func encodeSpec(s *batchSpec) ([]byte, error) { return json.Marshal(s) }

func decodeSpec(b []byte) (*batchSpec, error) {
	var s batchSpec
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

const sysCF = "sys"
const markerPrefix = "batch/"

func markerKey(inc uint64, bid int64) []byte {
	return []byte(fmt.Sprintf("%s%016x-%06d", markerPrefix, inc, bid))
}

// kvModel is the independent in-memory oracle: cf -> user key -> value.
// A key absent from the map means deleted/never written.
type kvModel map[string]map[string][]byte

func newModel() kvModel { return kvModel{} }

func (m kvModel) apply(s *batchSpec) {
	for _, op := range s.Ops {
		cf, ok := m[op.CF]
		if !ok {
			cf = map[string][]byte{}
			m[op.CF] = cf
		}
		k := string(op.Key)
		if op.Del {
			delete(cf, k)
		} else {
			cf[k] = append([]byte(nil), op.Val...)
		}
	}
}

// scanCFMap reads the live logical contents of one CF through a snapshot.
func scanCFMap(snap *lsm.Snapshot, cf string) (map[string][]byte, error) {
	it, err := snap.NewIterator(cf)
	if err != nil {
		return nil, err
	}
	defer it.Close()
	out := map[string][]byte{}
	for it.Valid() {
		if !it.Deleted() {
			out[string(it.Key())] = append([]byte(nil), it.Value()...)
		}
		it.Next()
	}
	return out, it.Err()
}

type verifyReport struct {
	Dir        string
	Batches    int
	MaxSeq     uint64
	CFsLive    []string
	CFsDropped []string
	Keys       map[string]int
	Mismatches []string
}

// verifyDir opens dir and compares every live CF against the marker-derived
// oracle. It also checks that oracle CFs which are no longer live were
// explicitly dropped.
func verifyDir(dir string) (*verifyReport, error) {
	db, err := lsm.Open(dir, chaosOptions())
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", dir, err)
	}
	defer db.Close()

	rep := &verifyReport{Dir: dir, Keys: map[string]int{}}
	rep.CFsLive = db.ListCFs()
	rep.CFsDropped = db.ListDroppedCFs()
	droppedSet := map[string]bool{}
	for _, n := range rep.CFsDropped {
		droppedSet[n] = true
	}

	snap, err := db.NewSnapshot()
	if err != nil {
		return nil, err
	}
	defer snap.Close()

	// Collect committed batch specs ordered by their engine sequence. The
	// marker record's internal seq is the batch's global commit seq.
	type committed struct {
		seq  uint64
		spec *batchSpec
	}
	var commits []committed
	sysIt, err := snap.NewIterator(sysCF)
	if err != nil {
		return nil, fmt.Errorf("open sys cf: %w", err)
	}
	for sysIt.Valid() {
		k := sysIt.Key()
		if strings.HasPrefix(string(k), markerPrefix) {
			sp, derr := decodeSpec(sysIt.Value())
			if derr != nil {
				rep.Mismatches = append(rep.Mismatches, fmt.Sprintf("corrupt marker %q: %v", k, derr))
			} else {
				seq := sysIt.Seq()
				commits = append(commits, committed{seq: seq, spec: sp})
				if seq > rep.MaxSeq {
					rep.MaxSeq = seq
				}
			}
		}
		sysIt.Next()
	}
	if err := sysIt.Err(); err != nil {
		return nil, err
	}
	sysIt.Close()

	sort.Slice(commits, func(i, j int) bool { return commits[i].seq < commits[j].seq })
	rep.Batches = len(commits)

	model := newModel()
	for _, c := range commits {
		model.apply(c.spec)
	}

	liveSet := map[string]bool{}
	for _, n := range rep.CFsLive {
		liveSet[n] = true
	}

	// Compare every live data CF against the oracle.
	for _, cf := range rep.CFsLive {
		if cf == sysCF {
			continue
		}
		actual, err := scanCFMap(snap, cf)
		if err != nil {
			return nil, fmt.Errorf("scan cf %s: %w", cf, err)
		}
		rep.Keys[cf] = len(actual)
		want := model[cf]
		if want == nil {
			want = map[string][]byte{}
		}
		if len(actual) != len(want) {
			rep.Mismatches = append(rep.Mismatches, fmt.Sprintf(
				"cf %s: key count actual=%d oracle=%d", cf, len(actual), len(want)))
		}
		for k, wv := range want {
			av, ok := actual[k]
			if !ok {
				rep.Mismatches = append(rep.Mismatches, fmt.Sprintf("cf %s missing key %q (want %q)", cf, k, wv))
				continue
			}
			if string(av) != string(wv) {
				rep.Mismatches = append(rep.Mismatches, fmt.Sprintf(
					"cf %s key %q value mismatch actual=%q want=%q", cf, k, av, wv))
			}
		}
		for k := range actual {
			if _, ok := want[k]; !ok {
				rep.Mismatches = append(rep.Mismatches, fmt.Sprintf("cf %s unexpected key %q", cf, k))
			}
		}
		if len(rep.Mismatches) > 20 {
			break
		}
	}

	// Oracle CFs that are not live must have been dropped.
	for cf := range model {
		if cf == sysCF || liveSet[cf] || droppedSet[cf] {
			continue
		}
		rep.Mismatches = append(rep.Mismatches, fmt.Sprintf(
			"cf %q has %d oracle keys but is neither live nor recorded dropped", cf, len(model[cf])))
	}

	return rep, nil
}

func (r *verifyReport) String() string {
	var b strings.Builder
	fmt.Fprintf(&b, "VERIFY %s: batches=%d maxSeq=%d liveCFs=%v droppedCFs=%v keys=%v\n",
		r.Dir, r.Batches, r.MaxSeq, r.CFsLive, r.CFsDropped, r.Keys)
	if len(r.Mismatches) > 0 {
		fmt.Fprintf(&b, "MISMATCHES (%d):\n", len(r.Mismatches))
		for _, m := range r.Mismatches {
			b.WriteString("  - " + m + "\n")
		}
	} else {
		b.WriteString("  zero diff against marker oracle\n")
	}
	return b.String()
}

// runVerifyCLI implements the `verify` subcommand.
func runVerifyCLI(dir string) int {
	rep, err := verifyDir(dir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "verify failed: %v\n", err)
		return 2
	}
	fmt.Print(rep.String())
	if len(rep.Mismatches) != 0 {
		return 1
	}
	return 0
}

// exportCheck exports dir to a fresh staging directory and proves the clone
// matches the source snapshot exactly.
func runExportCheckCLI(srcDir, dstDir string) int {
	db, err := lsm.Open(srcDir, chaosOptions())
	if err != nil {
		fmt.Fprintf(os.Stderr, "export-check open source: %v\n", err)
		return 2
	}
	defer db.Close()

	snap, err := db.NewSnapshot()
	if err != nil {
		fmt.Fprintf(os.Stderr, "snapshot: %v\n", err)
		return 2
	}
	expected := map[string]map[string][]byte{}
	for _, cf := range db.ListCFs() {
		m, err := scanCFMap(snap, cf)
		if err != nil {
			snap.Close()
			fmt.Fprintf(os.Stderr, "scan %s: %v\n", cf, err)
			return 2
		}
		expected[cf] = m
	}
	if dstDir == "" {
		dstDir = fmt.Sprintf("%s/exports/cli-check-%d", srcDir, os.Getpid())
	}
	_ = os.RemoveAll(dstDir)
	if err := db.ExportSnapshotTo(dstDir, snap); err != nil {
		snap.Close()
		fmt.Fprintf(os.Stderr, "export: %v\n", err)
		return 2
	}
	seq := snap.Seq()
	snap.Close()

	exp, err := lsm.Open(dstDir, chaosOptions())
	if err != nil {
		fmt.Fprintf(os.Stderr, "open export %s: %v\n", dstDir, err)
		return 2
	}
	defer exp.Close()
	gotCFs := exp.ListCFs()
	if fmt.Sprint(gotCFs) != fmt.Sprint(sortedKeys(expected)) {
		fmt.Printf("EXPORT CHECK FAIL: cf sets differ: export=%v source=%v\n", gotCFs, sortedKeys(expected))
		return 1
	}
	for cf, want := range expected {
		// Read at the export's own latest snapshot; the clone was written at
		// source seq and contains exactly that view.
		esnap, err := exp.NewSnapshot()
		if err != nil {
			fmt.Fprintf(os.Stderr, "export snapshot: %v\n", err)
			return 2
		}
		got, err := scanCFMap(esnap, cf)
		esnap.Close()
		if err != nil {
			fmt.Fprintf(os.Stderr, "scan export %s: %v\n", cf, err)
			return 2
		}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			fmt.Printf("EXPORT CHECK FAIL cf=%s: export has %d keys, source %d\n", cf, len(got), len(want))
			return 1
		}
	}
	fmt.Printf("EXPORT CHECK OK %s seq=%d cfs=%d\n", dstDir, seq, len(expected))
	return 0
}

func sortedKeys(m map[string]map[string][]byte) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

func chaosOptions() *lsm.Options {
	o := lsm.DefaultOptions()
	o.MemTableBytes = 32 << 10
	o.L0Trigger = 3
	o.LevelBaseBytes = 64 << 10
	o.MaxLevels = 4
	o.Logger = func(string, ...any) {}
	return o
}
