package lamp

import (
	"bytes"
	"testing"
)

func FuzzChunkEquivalence(f *testing.F) {
	seeds := []string{
		"A,1,\"x\ny\"\nB,2,z\n",
		"A,1,\"a\"\"b\"\n",
		"A,1,\"a\\\"b\"\n",
		"A,1,x\n\nB,2,y",
		"A,1,\"unclosed",
		"A,1,x\r\nB,2,y\r\n",
		" \"A\",1,\"b\"\n",
	}
	for _, s := range seeds {
		f.Add([]byte(s), 3)
	}
	f.Fuzz(func(t *testing.T, data []byte, chunk int) {
		// Pick one of several separator conventions from the first byte so
		// quoting, escaping and multi-byte tokens all get exercised.
		variants := []Dialect{
			{Batch: "f", Columns: []string{"lamp", "qty", "remark"}},
			{Batch: "f", Columns: []string{"lamp", "qty", "remark"}, Delimiter: ";", Quote: "'"},
			{Batch: "f", Columns: []string{"lamp", "qty", "remark"}, Escape: "\\"},
			{Batch: "f", Columns: []string{"lamp", "qty", "remark"}, Delimiter: "||", Quote: "~~", Escape: "^"},
			{Batch: "f", Columns: []string{"lamp", "qty", "remark"}, HasHeader: true},
			{Batch: "f", Columns: []string{"lamp", "qty", "remark"}, Newline: "crlf"},
		}
		var pick byte
		if len(data) > 0 {
			pick = data[0]
		}
		d := variants[int(pick)%len(variants)]
		// collect signature: items + errors with remark, independent of split
		run := func(step int) (string, string) {
			var items []Item
			var errs []ErrorInfo
			var text []byte
			var pair int64
			im := New(Options{Handler: func(ev Event) error {
				switch ev.Kind {
				case EventPairData:
					if ev.PairIdx != pair {
						pair, text = ev.PairIdx, text[:0]
					}
					text = append(text, ev.Data...)
				case EventItem:
					it := Item{Record: *ev.Record}
					if pair == ev.PairIdx {
						it.Remark = string(text)
					}
					items = append(items, it)
					pair, text = 0, text[:0]
				case EventError:
					errs = append(errs, *ev.Err)
					pair, text = 0, text[:0]
				}
				return nil
			}})
			b, err := im.BeginBatch(d)
			if err != nil {
				return "DECL:" + err.Error(), ""
			}
			if step <= 0 {
				step = len(data)
				if step == 0 {
					step = 1
				}
			}
			for off := 0; off < len(data); off += step {
				end := off + step
				if end > len(data) {
					end = len(data)
				}
				if err := b.Feed(data[off:end]); err != nil {
					return "FEED:" + err.Error(), ""
				}
			}
			if err := b.Close(); err != nil {
				return "CLOSE:" + err.Error(), ""
			}
			var ib bytes.Buffer
			for _, it := range items {
				ib.WriteString(it.Record.Lamp + "|" + it.Record.QuantityRaw + "|" + it.Remark + "|")
				for _, f := range it.Fields {
					ib.WriteString(string(rune(f.Start)) + ":" + string(rune(f.End)) + ",")
				}
				ib.WriteByte(';')
			}
			var eb bytes.Buffer
			for _, e := range errs {
				eb.WriteString(e.Code + "@" + string(rune(e.RowStart)) + "-" + string(rune(e.RowEnd)) + ";")
			}
			return ib.String(), eb.String()
		}
		wantI, wantE := run(0)
		for _, step := range []int{1, 2, 5} {
			gotI, gotE := run(step)
			if gotI != wantI || gotE != wantE {
				t.Fatalf("split %d differs:\nitems %q vs %q\nerrors %q vs %q", step, gotI, wantI, gotE, wantE)
			}
		}
		_ = chunk
	})
}
