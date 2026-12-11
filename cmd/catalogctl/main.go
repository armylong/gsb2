package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"

	"gsb2/tasks/repo/catalog"
)

// catalogctl is a line-oriented console. It reads one JSON request per line
// from stdin and writes one JSON reply per line to stdout, so runs can be
// captured and diffed byte-for-byte.
//
//	{"op":"open","dir":"...","budget_mb":64,"max_versions":20}
//	{"op":"create","id":"A","name":"...","records":[{"code":"...","payload":"..."}]}
//	{"op":"swap","a":"A","b":"B","pairs":[{"in_a":"...","in_b":"..."}]}
//	{"op":"delete","id":"A"}
//	{"op":"get","code":"...","at_seq":3}
//	{"op":"batch","id":"..."}
//	{"op":"list","prefix":"","batch":"","limit":100,"cursor":"...","at_seq":3}
//	{"op":"compact"}
//	{"op":"stats"}
//	{"op":"retained"}
//	{"op":"close"}
//	{"op":"quit"}
//
// Passing at_seq pins a read to one retained version; without it the current
// version is used.
type request struct {
	Op          string  `json:"op"`
	Dir         string  `json:"dir"`
	BudgetMB    int64   `json:"budget_mb"`
	MaxVersions int     `json:"max_versions"`
	AtSeq       *uint64 `json:"at_seq"`
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	A           string  `json:"a"`
	B           string  `json:"b"`
	Code        string  `json:"code"`
	Prefix      string  `json:"prefix"`
	Batch       string  `json:"batch"`
	Limit       int     `json:"limit"`
	Cursor      string  `json:"cursor"`
	Records     []struct {
		Code    string `json:"code"`
		Payload string `json:"payload"`
	} `json:"records"`
	Pairs []struct {
		InA string `json:"in_a"`
		InB string `json:"in_b"`
	} `json:"pairs"`
}

type reply = map[string]any

func main() {
	fsyncOpt := flag.Bool("fsync", false, "wait for durable writes before replying")
	flag.Parse()

	var eng *catalog.Engine
	out := json.NewEncoder(os.Stdout)
	out.SetEscapeHTML(false)
	emit := func(v reply) { _ = out.Encode(v) }
	fail := func(err error) { emit(reply{"error": err.Error()}) }

	version := func(at *uint64) (*catalog.Version, error) {
		if eng == nil {
			return nil, fmt.Errorf("not open")
		}
		if at == nil {
			return eng.Current(), nil
		}
		v, ok := eng.AtSeq(*at)
		if !ok {
			return nil, catalog.ErrVersionRetired
		}
		return v, nil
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
			emit(reply{"error": "bad request: " + err.Error()})
			continue
		}
		switch req.Op {
		case "open":
			if eng != nil {
				fail(fmt.Errorf("already open"))
				continue
			}
			e, err := catalog.Open(req.Dir, catalog.Options{
				MemoryBudgetBytes: req.BudgetMB << 20,
				MaxReadVersions:   req.MaxVersions,
				DisableFsync:      !*fsyncOpt,
			})
			if err != nil {
				fail(err)
				continue
			}
			eng = e
			emit(reply{"ok": true, "seq": e.Current().Seq(), "retained": e.RetainedSeqs()})
		case "create":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			recs := make([]catalog.NewRecord, 0, len(req.Records))
			for _, r := range req.Records {
				recs = append(recs, catalog.NewRecord{Code: r.Code, Payload: []byte(r.Payload)})
			}
			seq, err := eng.CreateBatch(req.ID, req.Name, recs)
			if err != nil {
				fail(err)
				continue
			}
			emit(reply{"ok": true, "seq": seq})
		case "swap":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			pairs := make([]catalog.CodePair, 0, len(req.Pairs))
			for _, p := range req.Pairs {
				pairs = append(pairs, catalog.CodePair{InBatchA: p.InA, InBatchB: p.InB})
			}
			seq, err := eng.SwapCodes(req.A, req.B, pairs)
			if err != nil {
				fail(err)
				continue
			}
			emit(reply{"ok": true, "seq": seq})
		case "delete":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			seq, err := eng.DeleteBatch(req.ID)
			if err != nil {
				fail(err)
				continue
			}
			emit(reply{"ok": true, "seq": seq})
		case "get":
			v, err := version(req.AtSeq)
			if err != nil {
				fail(err)
				continue
			}
			rec, ok, err := v.GetRecord(req.Code)
			if err != nil {
				fail(err)
				continue
			}
			if !ok {
				emit(reply{"found": false, "seq": v.Seq()})
				continue
			}
			emit(reply{"found": true, "code": rec.Code, "batch": rec.Batch, "payload": string(rec.Payload), "seq": v.Seq()})
		case "batch":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			v, err := version(req.AtSeq)
			if err != nil {
				fail(err)
				continue
			}
			b, ok, err := v.GetBatch(req.ID)
			if err != nil {
				fail(err)
				continue
			}
			emit(reply{"found": ok, "id": b.ID, "name": b.Name, "count": b.Count, "created_seq": b.CreatedSeq, "seq": v.Seq()})
		case "list":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			opts := catalog.ListOptions{Prefix: req.Prefix, Batch: req.Batch, Limit: req.Limit}
			if req.Cursor != "" {
				tok, err := catalog.DecodeCursorToken(req.Cursor)
				if err != nil {
					fail(err)
					continue
				}
				opts.Cursor = tok
			}
			if req.AtSeq != nil && opts.Cursor == nil {
				opts.Cursor = &catalog.CursorToken{Seq: *req.AtSeq}
			}
			p, err := eng.List(opts)
			if err != nil {
				fail(err)
				continue
			}
			items := make([]reply, 0, len(p.Items))
			for _, it := range p.Items {
				items = append(items, reply{"code": it.Code, "batch": it.Batch, "payload": string(it.Payload)})
			}
			res := reply{"seq": p.Seq, "items": items, "has_more": p.Next != nil}
			if p.Next != nil {
				res["cursor"] = p.Next.Encode()
			}
			emit(res)
		case "compact":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			if err := eng.Compact(); err != nil {
				fail(err)
				continue
			}
			emit(reply{"ok": true, "seq": eng.Current().Seq()})
		case "stats":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			s := eng.Stats()
			emit(reply{"seq": s.Seq, "pages": s.Pages, "records": s.Records, "batches": s.Batches,
				"generation": s.Generation, "cache_bytes": s.CacheBytes, "compactions": s.Compactions,
				"retained": eng.RetainedSeqs()})
		case "retained":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			emit(reply{"retained": eng.RetainedSeqs()})
		case "close":
			if eng == nil {
				fail(fmt.Errorf("not open"))
				continue
			}
			if err := eng.Close(); err != nil {
				fail(err)
				continue
			}
			eng = nil
			emit(reply{"ok": true})
		case "quit":
			emit(reply{"ok": true})
			return
		default:
			emit(reply{"error": "unknown op " + req.Op})
		}
	}
	if err := sc.Err(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
