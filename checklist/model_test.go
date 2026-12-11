package checklist

import (
	"context"
	"fmt"
	"math/rand"
	"reflect"
	"testing"
)

// mVer is one full state version of a model key with field provenance.
type mVer struct {
	seq        uint64
	op         string
	group, req string
	status     Status
	reason     string
	focus      Focus
	statusRef  Ref
	focusRef   Ref
	born       uint64
}

type mKey struct {
	key      FrameKey
	versions []mVer
}

type model struct {
	seq      uint64
	keys     map[string]*mKey
	versions map[string]uint64 // engine version id -> anchor seq
	signoffs int
}

func newModel() *model {
	return &model{keys: make(map[string]*mKey), versions: make(map[string]uint64)}
}

func (m *model) keyEntity(k FrameKey) *mKey {
	c := k.Canonical()
	mk := m.keys[c]
	if mk == nil {
		mk = &mKey{key: k}
		m.keys[c] = mk
	}
	return mk
}

func (m *model) add(seq uint64, group, req string, specs []FrameInput) {
	for _, sp := range specs {
		mk := m.keyEntity(sp.Key)
		v := mVer{seq: seq, op: "add", group: group, req: req, status: StatusActive, born: seq,
			statusRef: Ref{Seq: seq, Group: group, RequestID: req}}
		if sp.Focus != nil {
			v.focus = *sp.Focus
			v.focusRef = Ref{Seq: seq, Group: group, RequestID: req}
		}
		mk.versions = append(mk.versions, v)
	}
}

func (m *model) voidRange(seq uint64, group, req, reason string, r FrameRange) {
	lo := FrameKey{Station: r.Station, Date: r.Date, Frame: r.From}.Canonical()
	hi := FrameKey{Station: r.Station, Date: r.Date, Frame: r.To}.Canonical()
	for c, mk := range m.keys {
		if c < lo || c > hi {
			continue
		}
		prev := mk.versions[len(mk.versions)-1]
		v := prev
		v.seq = seq
		v.op = "void"
		v.group, v.req = group, req
		v.status = StatusVoid
		v.reason = reason
		v.statusRef = Ref{Seq: seq, Group: group, RequestID: req}
		mk.versions = append(mk.versions, v)
	}
}

func (m *model) correct(seq uint64, group, req string, updates map[string]Focus) {
	for c, f := range updates {
		mk := m.keys[c]
		if mk == nil {
			continue
		}
		prev := mk.versions[len(mk.versions)-1]
		v := prev
		v.seq = seq
		v.op = "correct"
		v.group, v.req = group, req
		v.focus = f
		v.focusRef = Ref{Seq: seq, Group: group, RequestID: req}
		mk.versions = append(mk.versions, v)
	}
}

// dump returns the expected FrameView list at anchor, key-sorted.
func (m *model) dump(anchor uint64, includeVoid bool) []FrameView {
	cs := make([]string, 0, len(m.keys))
	for c := range m.keys {
		cs = append(cs, c)
	}
	sortStrings(cs)
	var out []FrameView
	for _, c := range cs {
		mk := m.keys[c]
		var vis *mVer
		for i := len(mk.versions) - 1; i >= 0; i-- {
			if mk.versions[i].seq <= anchor {
				vis = &mk.versions[i]
				break
			}
		}
		if vis == nil {
			continue
		}
		if !includeVoid && vis.status == StatusVoid {
			continue
		}
		out = append(out, FrameView{
			Key:          mk.key,
			Status:       vis.status,
			VoidReason:   vis.reason,
			Focus:        vis.focus,
			BornSeq:      vis.born,
			StatusWinner: vis.statusRef,
			FocusWinner:  vis.focusRef,
		})
	}
	return out
}

func sortStrings(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j-1] > s[j]; j-- {
			s[j-1], s[j] = s[j], s[j-1]
		}
	}
}

func viewsEqual(got, want []FrameView) bool {
	if got == nil {
		got = []FrameView{}
	}
	if want == nil {
		want = []FrameView{}
	}
	return reflect.DeepEqual(got, want)
}

func TestRandomizedModelWithReopenAndCompact(t *testing.T) {
	if testing.Short() {
		t.Skip("model test is long")
	}
	for seed := int64(1); seed <= 4; seed++ {
		t.Run(fmt.Sprintf("seed-%d", seed), func(t *testing.T) {
			runModelSeed(t, seed, 220)
		})
	}
}

func runModelSeed(t *testing.T, seed int64, ops int) {
	ctx := context.Background()
	rng := rand.New(rand.NewSource(seed*1009 + 7))
	dir := t.TempDir()
	opts := Options{DisableFsync: true, MaxVersions: 4096, MemFlushCells: 64}
	s, err := Open(dir, opts)
	if err != nil {
		t.Fatal(err)
	}
	m := newModel()
	opCounter := 0
	soCounter := 0
	nextReq := func(prefix string) string {
		opCounter++
		return fmt.Sprintf("%s-s%d-%d", prefix, seed, opCounter)
	}
	groups := []string{"grp-A", "grp-B", "grp-C"}
	pickGroup := func() string { return groups[rng.Intn(len(groups))] }
	domain := "2026-01-0" + string(rune('1'+rng.Intn(3))) // dates 2026-01-01..03
	stations := []string{"STA", "STB"}

	closeAndReopen := func() {
		t.Helper()
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		s2, err := Open(dir, opts)
		if err != nil {
			t.Fatalf("reopen: %v", err)
		}
		s = s2
	}

	assertDump := func(vid string, anchor uint64, includeVoid bool) {
		t.Helper()
		p, err := s.Page(PageQuery{VersionID: vid, Limit: 10000, IncludeVoid: includeVoid})
		if err != nil {
			t.Fatalf("page %s anchor %d: %v", vid, anchor, err)
		}
		if p.HasMore {
			t.Fatalf("unexpected has-more for model pool")
		}
		got := p.Items
		want := m.dump(anchor, includeVoid)
		if !viewsEqual(got, want) {
			t.Fatalf("dump mismatch at %s anchor %d includeVoid=%v\n got %d rows, want %d", vid, anchor, includeVoid, len(got), len(want))
			for i := 0; i < len(got) && i < len(want); i++ {
				if !reflect.DeepEqual(got[i], want[i]) {
					t.Fatalf("first diff at row %d:\n got  %+v\n want %+v", i, got[i], want[i])
					break
				}
			}
		}
	}

	// Register a model/engine version pair.
	registerVersion := func() string {
		v, err := s.CreateVersion()
		if err != nil {
			t.Fatalf("create version: %v", err)
		}
		m.versions[v.ID()] = m.seq
		return v.ID()
	}

	for i := 0; i < ops; i++ {
		choice := rng.Intn(100)
		switch {
		case choice < 14: // add explicit/range
			seq := m.seq + 1
			group, req := pickGroup(), nextReq("add")
			var specs []FrameInput
			if rng.Intn(2) == 0 {
				r := FrameRange{Station: stations[rng.Intn(2)], Date: domain, From: int64(1 + rng.Intn(20)), To: int64(40 + rng.Intn(40))}
				if r.To < r.From {
					r.From, r.To = r.To, r.From
				}
				var foc *Focus
				if rng.Intn(2) == 0 {
					f := Focus{Score: rng.Float64() * 10, State: FocusSharp}
					foc = &f
				}
				rr := r
				if _, err := s.AddFrames(ctx, AddRequest{Group: group, RequestID: req, Range: &rr, RangeFocus: foc}); err != nil {
					t.Fatalf("add range: %v", err)
				}
				for _, k := range r.keys() {
					var f *Focus
					if foc != nil {
						fc := *foc
						f = &fc
					}
					specs = append(specs, FrameInput{Key: k, Focus: f})
				}
			} else {
				n := 1 + rng.Intn(8)
				for j := 0; j < n; j++ {
					k := FrameKey{Station: stations[rng.Intn(2)], Date: domain, Frame: int64(1 + rng.Intn(90))}
					var foc *Focus
					if rng.Intn(2) == 0 {
						f := Focus{Score: rng.Float64() * 10, State: FocusState(1 + rng.Intn(3))}
						foc = &f
					}
					specs = append(specs, FrameInput{Key: k, Focus: foc})
				}
				if _, err := s.AddFrames(ctx, AddRequest{Group: group, RequestID: req, Frames: specs}); err != nil {
					t.Fatalf("add explicit: %v", err)
				}
			}
			m.seq = seq
			m.add(seq, group, req, specs)

		case choice < 38: // void range
			seq := m.seq + 1
			group, req := pickGroup(), nextReq("void")
			r := FrameRange{Station: stations[rng.Intn(2)], Date: domain, From: int64(1 + rng.Intn(70)), To: int64(1 + rng.Intn(90))}
			if r.To < r.From {
				r.From, r.To = r.To, r.From
			}
			reason := []string{"condensation", "dew", "bad-seeing"}[rng.Intn(3)]
			if _, err := s.VoidRange(ctx, VoidRangeRequest{Group: group, RequestID: req, Range: r, Reason: reason}); err != nil {
				t.Fatalf("void: %v", err)
			}
			m.seq = seq
			m.voidRange(seq, group, req, reason, r)

		case choice < 68: // correct focus
			seq := m.seq + 1
			group, req := pickGroup(), nextReq("corr")
			updates := map[string]Focus{}
			if rng.Intn(2) == 0 && len(m.keys) > 0 {
				r := FrameRange{Station: stations[rng.Intn(2)], Date: domain, From: int64(1 + rng.Intn(60)), To: int64(20 + rng.Intn(70))}
				if r.To < r.From {
					r.From, r.To = r.To, r.From
				}
				f := Focus{Score: rng.Float64() * 10, State: FocusCorrected, Note: "model"}
				rr := r
				if _, err := s.CorrectFocus(ctx, CorrectFocusRequest{Group: group, RequestID: req, Range: &rr, RangeFocus: &f}); err != nil {
					t.Fatalf("correct range: %v", err)
				}
				for c, mk := range m.keys {
					loC := FrameKey{Station: r.Station, Date: r.Date, Frame: r.From}.Canonical()
					hiC := FrameKey{Station: r.Station, Date: r.Date, Frame: r.To}.Canonical()
					if c >= loC && c <= hiC {
						updates[c] = f
						_ = mk
					}
				}
			} else {
				n := 1 + rng.Intn(6)
				var items []FocusItem
				allKeys := make([]string, 0, len(m.keys))
				for c := range m.keys {
					allKeys = append(allKeys, c)
				}
				if len(allKeys) == 0 {
					// No frames exist yet: nothing to correct; skip this op.
					continue
				}
				for j := 0; j < n; j++ {
					c := allKeys[rng.Intn(len(allKeys))]
					k, _ := ParseCanonical(c)
					f := Focus{Score: rng.Float64() * 10, State: FocusState(1 + rng.Intn(3))}
					items = append(items, FocusItem{Key: k, Focus: f})
					updates[c] = f
				}
				// Occasionally include a missing key to exercise atomic reject.
				if rng.Intn(10) == 0 {
					missing := FrameKey{Station: "NOPE", Date: domain, Frame: 9999}
					items = append(items, FocusItem{Key: missing, Focus: Focus{Score: 1, State: FocusCorrected}})
					before := s.Stats().DataSeq
					_, err := s.CorrectFocus(ctx, CorrectFocusRequest{Group: group, RequestID: req + "-bad", Items: items})
					if err == nil {
						t.Fatal("expected ErrNotFound for missing key")
					}
					if s.Stats().DataSeq != before {
						t.Fatalf("failed correction advanced seq")
					}
					continue
				}
				if _, err := s.CorrectFocus(ctx, CorrectFocusRequest{Group: group, RequestID: req, Items: items}); err != nil {
					t.Fatalf("correct items: %v", err)
				}
			}
			m.seq = seq
			m.correct(seq, group, req, updates)

		case choice < 78: // create version + compare head
			vid := registerVersion()
			assertDump(vid, m.seq, rng.Intn(2) == 0)

		case choice < 88: // compare a random existing version
			if len(m.versions) > 0 {
				ids := make([]string, 0, len(m.versions))
				for id := range m.versions {
					ids = append(ids, id)
				}
				vid := ids[rng.Intn(len(ids))]
				assertDump(vid, m.versions[vid], rng.Intn(2) == 0)
			}

		case choice < 94: // compaction then compare
			if _, err := s.Compact(ctx); err != nil {
				t.Fatalf("compact: %v", err)
			}
			if len(m.versions) > 0 {
				ids := make([]string, 0, len(m.versions))
				for id := range m.versions {
					ids = append(ids, id)
				}
				vid := ids[rng.Intn(len(ids))]
				assertDump(vid, m.versions[vid], true)
			}
			head := registerVersion()
			assertDump(head, m.seq, true)

		default: // reopen, then compare everything still registered
			closeAndReopen()
			for vid, anchor := range m.versions {
				assertDump(vid, anchor, rng.Intn(2) == 0)
			}
			// Sign-off round trip on a random version after reopen.
			if len(m.versions) > 0 && rng.Intn(2) == 0 {
				ids := make([]string, 0, len(m.versions))
				for id := range m.versions {
					ids = append(ids, id)
				}
				vid := ids[rng.Intn(len(ids))]
				soCounter++
				rec, err := s.SignOff(ctx, SignOffRequest{
					Reviewer: "model-bai", RequestID: fmt.Sprintf("so-s%d-%d", seed, soCounter),
					VersionID: vid, Limit: 50, IncludeVoid: true,
				})
				if err != nil {
					t.Fatalf("signoff: %v", err)
				}
				m.signoffs++
				ver, err := s.VerifySignOff(ctx, rec.ID)
				if err != nil || !ver.Matches {
					t.Fatalf("verify model signoff %s: %+v err=%v", rec.ID, ver, err)
				}
			}
		}
	}

	// Final full verification after one more reopen.
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2, err := Open(dir, opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s2.Close() }()
	s = s2
	for vid, anchor := range m.versions {
		p, err := s.Page(PageQuery{VersionID: vid, Limit: 10000, IncludeVoid: true})
		if err != nil {
			t.Fatalf("final page %s: %v", vid, err)
		}
		want := m.dump(anchor, true)
		if !viewsEqual(p.Items, want) {
			t.Fatalf("final dump mismatch for %s anchor %d: got %d want %d", vid, anchor, len(p.Items), len(want))
		}
	}
	if got := len(s.ListSignOffs("", 0)); got != m.signoffs {
		t.Fatalf("signoffs after final reopen=%d want %d", got, m.signoffs)
	}
}
