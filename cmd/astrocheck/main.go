// Command astrocheck is a line-oriented JSON console for the checklist library.
// It reads one JSON request per stdin line and writes one JSON reply per line,
// so end-to-end scenarios can be scripted and diffed.
//
//	{"op":"open","dir":"/tmp/x","max_versions":20,"cache_mb":48}
//	{"op":"version_create"}
//	{"op":"add","group":"g1","request_id":"r1","frames":[{"key":{"station":"AST","date":"2026-12-11","frame":1},"focus":{"score":0.9,"state":"sharp"}}]}
//	{"op":"add","group":"g1","request_id":"r2","range":{"station":"AST","date":"2026-12-11","from":1,"to":100},"range_focus":{"score":1.0,"state":"sharp"}}
//	{"op":"void_range","group":"night","request_id":"r3","range":{...},"reason":"condensation"}
//	{"op":"correct_focus","group":"dayB","request_id":"r4","items":[{"key":{...},"focus":{...}}]}
//	{"op":"page","version_id":"V-000001","limit":1000,"cursor":"...","include_void":false}
//	{"op":"get","version_id":"V-000001","key":{...}}
//	{"op":"signoff","reviewer":"bai","version_id":"V-000001","limit":1000}
//	{"op":"signoff_list"} | {"op":"signoff_get","id":"SO-000001"} | {"op":"signoff_verify","id":"SO-000001"}
//	{"op":"version_list"} | {"op":"version_restore","id":"V-000001"} | {"op":"version_close","id":"V-000001"} | {"op":"version_delete","id":"V-000001"}
//	{"op":"position_save",...} | {"op":"position_get",...}
//	{"op":"compact"} | {"op":"stats"} | {"op":"recovery"} | {"op":"close"} | {"op":"quit"}
//
// Set ASTROCHECK_CRASH_STAGE=<stage> to hard-exit(99) inside the matching
// commit/recovery milestone (data-frame-written|data-frame-synced|
// memtable-applied|ledger-appended|manifest-published|recovery-replayed).
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"

	"astrocheck/checklist"
)

type keyJSON struct {
	Station string `json:"station"`
	Date    string `json:"date"`
	Frame   int64  `json:"frame"`
}

func (k keyJSON) toKey() checklist.FrameKey {
	return checklist.FrameKey{Station: k.Station, Date: k.Date, Frame: k.Frame}
}

type scopeJSON struct {
	Station string `json:"station"`
	Date    string `json:"date"`
}

func (s scopeJSON) toScope() *checklist.KeyScope {
	return &checklist.KeyScope{Station: s.Station, Date: s.Date}
}

type rangeJSON struct {
	Station string `json:"station"`
	Date    string `json:"date"`
	From    int64  `json:"from"`
	To      int64  `json:"to"`
}

func (r rangeJSON) toRange() checklist.FrameRange {
	return checklist.FrameRange{Station: r.Station, Date: r.Date, From: r.From, To: r.To}
}

type focusJSON struct {
	Score float64 `json:"score"`
	State string  `json:"state"`
	Note  string  `json:"note"`
}

func (f focusJSON) toFocus() checklist.Focus {
	return checklist.Focus{Score: f.Score, State: parseFocusState(f.State), Note: f.Note}
}

func parseFocusState(s string) checklist.FocusState {
	switch strings.ToLower(s) {
	case "sharp":
		return checklist.FocusSharp
	case "corrected":
		return checklist.FocusCorrected
	case "poor":
		return checklist.FocusPoor
	case "unknown", "":
		return checklist.FocusUnknown
	default:
		return checklist.FocusState(0)
	}
}

type frameJSON struct {
	Key   keyJSON    `json:"key"`
	Focus *focusJSON `json:"focus,omitempty"`
}

type itemJSON struct {
	Key   keyJSON   `json:"key"`
	Focus focusJSON `json:"focus"`
}

type request struct {
	Op          string      `json:"op"`
	Dir         string      `json:"dir"`
	MaxVersions int         `json:"max_versions"`
	CacheMB     int64       `json:"cache_mb"`
	Group       string      `json:"group"`
	RequestID   string      `json:"request_id"`
	Reviewer    string      `json:"reviewer"`
	VersionID   string      `json:"version_id"`
	ID          string      `json:"id"`
	SignOffID   string      `json:"signoff_id"`
	Reason      string      `json:"reason"`
	Note        string      `json:"note"`
	Key         *keyJSON    `json:"key"`
	Start       *keyJSON    `json:"start"`
	Scope       *scopeJSON  `json:"scope"`
	Range       *rangeJSON  `json:"range"`
	Frames      []frameJSON `json:"frames"`
	Items       []itemJSON  `json:"items"`
	Focus       *focusJSON  `json:"focus"`
	RangeFocus  *focusJSON  `json:"range_focus"`
	Cursor      string      `json:"cursor"`
	Limit       int         `json:"limit"`
	IncludeVoid bool        `json:"include_void"`
	PageNo      int         `json:"page_no"`
	ReviewerQ   string      `json:"reviewer_filter"`
}

type reply = map[string]any

func main() {
	fsyncOpt := flag.Bool("fsync", false, "durably sync WAL frames before replying")
	flag.Parse()

	out := json.NewEncoder(os.Stdout)
	out.SetEscapeHTML(false)
	emit := func(v reply) { _ = out.Encode(v) }
	fail := func(err error) { emit(reply{"ok": false, "error": err.Error()}) }

	var eng *checklist.Store
	ctx := context.Background()

	crashHook := func(stage string) error {
		if want := os.Getenv("ASTROCHECK_CRASH_STAGE"); want != "" && stage == want {
			fmt.Fprintf(os.Stderr, "astrocheck: crash injection at %s\n", stage)
			os.Exit(99)
		}
		return nil
	}

	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 0, 1<<20), 1<<26)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		var req request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			fail(fmt.Errorf("bad request: %w", err))
			continue
		}
		handle := func() reply {
			switch req.Op {
			case "open":
				if eng != nil {
					return reply{"ok": false, "error": "already open"}
				}
				opts := checklist.Options{
					MaxVersions:  req.MaxVersions,
					CacheBytes:   req.CacheMB << 20,
					DisableFsync: !*fsyncOpt,
					CrashHook:    crashHook,
				}
				e, err := checklist.Open(req.Dir, opts)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				eng = e
				return reply{"ok": true, "seq": e.Stats().DataSeq, "versions": e.ListVersions(), "recovery": e.RecoveryReport()}

			case "close":
				if eng == nil {
					return reply{"ok": false, "error": "not open"}
				}
				if err := eng.Close(); err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				eng = nil
				return reply{"ok": true}

			case "quit":
				if eng != nil {
					_ = eng.Close()
				}
				emit(reply{"ok": true, "bye": true})
				os.Exit(0)
				return reply{}

			case "version_create":
				v, err := eng.CreateVersion()
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "version": v.Info()}

			case "version_list":
				return reply{"ok": true, "versions": eng.ListVersions()}

			case "version_restore":
				v, err := eng.RestoreVersion(req.ID)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "version": v.Info()}

			case "version_close":
				if err := eng.CloseVersion(req.ID); err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true}

			case "version_delete":
				if err := eng.DeleteVersion(req.ID, req.Reason); err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true}

			case "add":
				ar := checklist.AddRequest{Group: req.Group, RequestID: req.RequestID}
				for _, f := range req.Frames {
					var foc *checklist.Focus
					if f.Focus != nil {
						fv := f.Focus.toFocus()
						foc = &fv
					}
					ar.Frames = append(ar.Frames, checklist.FrameInput{Key: f.Key.toKey(), Focus: foc})
				}
				if req.Range != nil {
					r := req.Range.toRange()
					ar.Range = &r
				}
				if req.RangeFocus != nil {
					f := req.RangeFocus.toFocus()
					ar.RangeFocus = &f
				}
				res, err := eng.AddFrames(ctx, ar)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "result": res}

			case "void_range":
				vr := checklist.VoidRangeRequest{
					Group: req.Group, RequestID: req.RequestID,
					Range: req.Range.toRange(), Reason: req.Reason,
				}
				res, err := eng.VoidRange(ctx, vr)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "result": res}

			case "correct_focus":
				cr := checklist.CorrectFocusRequest{Group: req.Group, RequestID: req.RequestID}
				for _, it := range req.Items {
					cr.Items = append(cr.Items, checklist.FocusItem{Key: it.Key.toKey(), Focus: it.Focus.toFocus()})
				}
				if req.Range != nil {
					r := req.Range.toRange()
					cr.Range = &r
				}
				if req.RangeFocus != nil {
					f := req.RangeFocus.toFocus()
					cr.RangeFocus = &f
				}
				res, err := eng.CorrectFocus(ctx, cr)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "result": res}

			case "page":
				pq := checklist.PageQuery{
					VersionID:   req.VersionID,
					Cursor:      req.Cursor,
					Limit:       req.Limit,
					IncludeVoid: req.IncludeVoid,
				}
				if req.Start != nil {
					k := req.Start.toKey()
					pq.Start = &k
				}
				if req.Scope != nil {
					pq.Scope = req.Scope.toScope()
				}
				p, err := eng.Page(pq)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "page": p}

			case "get":
				if req.Key == nil {
					return reply{"ok": false, "error": "key required"}
				}
				v, err := eng.Get(req.VersionID, req.Key.toKey())
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "frame": v}

			case "signoff":
				sr := checklist.SignOffRequest{
					Reviewer: req.Reviewer, RequestID: req.RequestID,
					VersionID: req.VersionID, Cursor: req.Cursor,
					Limit: req.Limit, PageNo: req.PageNo, Note: req.Note,
					IncludeVoid: req.IncludeVoid,
				}
				if req.Start != nil {
					k := req.Start.toKey()
					sr.Start = &k
				}
				if req.Scope != nil {
					sr.Scope = req.Scope.toScope()
				}
				rec, err := eng.SignOff(ctx, sr)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "signoff": rec}

			case "signoff_list":
				return reply{"ok": true, "signoffs": eng.ListSignOffs(req.ReviewerQ, req.Limit)}

			case "signoff_get":
				id := req.SignOffID
				if id == "" {
					id = req.ID
				}
				rec, err := eng.GetSignOff(id)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "signoff": rec}

			case "signoff_verify":
				id := req.SignOffID
				if id == "" {
					id = req.ID
				}
				v, err := eng.VerifySignOff(ctx, id)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "verification": v}

			case "position_save":
				if err := eng.SaveReadingPosition(req.Reviewer, req.VersionID, req.Cursor); err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true}

			case "position_get":
				cursor, ok, err := eng.GetReadingPosition(req.Reviewer, req.VersionID)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "cursor": cursor, "found": ok}

			case "compact":
				st, err := eng.Compact(ctx)
				if err != nil {
					return reply{"ok": false, "error": err.Error()}
				}
				return reply{"ok": true, "compact": st, "stats": eng.Stats()}

			case "stats":
				return reply{"ok": true, "stats": eng.Stats()}

			case "recovery":
				return reply{"ok": true, "recovery": eng.RecoveryReport()}

			default:
				return reply{"ok": false, "error": "unknown op: " + req.Op}
			}
		}
		if eng == nil && req.Op != "open" && req.Op != "quit" {
			emit(reply{"ok": false, "error": "store not open"})
			continue
		}
		emit(handle())
	}
	if err := sc.Err(); err != nil {
		fmt.Fprintln(os.Stderr, "scan:", err)
		os.Exit(1)
	}
}
