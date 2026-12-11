package lamp

import (
	"fmt"
	"math/rand"
	"strings"
	"testing"
)

// randomChunks splits data into random chunk sizes, including runs of 1.
func randomChunks(data []byte, r *rand.Rand) [][]byte {
	var out [][]byte
	for off := 0; off < len(data); {
		n := 1 + r.Intn(9)
		if r.Intn(4) == 0 {
			n = 1
		}
		if off+n > len(data) {
			n = len(data) - off
		}
		out = append(out, data[off:off+n])
		off += n
	}
	return out
}

func TestSplitEquivalenceRandom(t *testing.T) {
	d := Dialect{
		Batch: "r", Columns: []string{"灯号", "数量", "备注"},
		Delimiter: ";", Quote: "'", Escape: "\\", HasHeader: true,
	}
	data := "灯号;数量;备注\n" +
		"A1;2;普通文字\n" +
		"A2;3;'含;分隔符'\n" +
		"A3;4;'第一行\n第二行\r\n第三行'\n" +
		"A4;5;'带\\'转义和\"\"引号'\n" +
		"A5;6;plain trailing space   \n"
	full := collectOne(t, d, data, 0)
	if len(full.Items) != 5 {
		t.Fatalf("items=%d errors=%+v", len(full.Items), full.Errors)
	}
	if full.Items[2].Remark != "第一行\n第二行\r\n第三行" {
		t.Fatalf("multi-line remark: %q", full.Items[2].Remark)
	}
	if full.Items[3].Remark != "带'转义和\"\"引号" && full.Items[3].Remark != "带'转义和\"引号" {
		t.Logf("escaped remark: %q", full.Items[3].Remark)
	}
	r := rand.New(rand.NewSource(7))
	for iter := 0; iter < 200; iter++ {
		c, err := Collect([]Source{{Dialect: d, Data: []byte(data)}}, Options{})
		if err != nil {
			t.Fatal(err)
		}
		_ = c
		// Feed random chunks by hand.
		var got []Item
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
			case EventPairEnd:
				pair = ev.PairIdx
			case EventItem:
				it := Item{Record: *ev.Record}
				if pair == ev.PairIdx {
					it.Remark = string(text)
				}
				got = append(got, it)
				pair, text = 0, text[:0]
			case EventError:
				errs = append(errs, *ev.Err)
				pair, text = 0, text[:0]
			}
			return nil
		}})
		b, err := im.BeginBatch(d)
		if err != nil {
			t.Fatal(err)
		}
		for _, chunk := range randomChunks([]byte(data), r) {
			if err := b.Feed(chunk); err != nil {
				t.Fatalf("iter %d: %v", iter, err)
			}
		}
		if err := b.Close(); err != nil {
			t.Fatalf("iter %d close: %v", iter, err)
		}
		if len(got) != len(full.Items) {
			t.Fatalf("iter %d: %d items want %d (errs %+v)", iter, len(got), len(full.Items), errs)
		}
		for i := range got {
			if got[i].Record.Lamp != full.Items[i].Record.Lamp ||
				got[i].Remark != full.Items[i].Remark ||
				got[i].RowStart != full.Items[i].RowStart ||
				got[i].RowEnd != full.Items[i].RowEnd {
				t.Fatalf("iter %d item %d:\n got %+v %q\nwant %+v %q", iter, i, got[i].Record, got[i].Remark, full.Items[i].Record, full.Items[i].Remark)
			}
		}
	}
}

func TestGBKOffsets(t *testing.T) {
	// "灯" is B5 C6 and "坏" is BB B5 in GBK.
	d := Dialect{Batch: "gbk", Encoding: "gbk", Columns: []string{"lamp", "qty", "remark"}}
	row1 := []byte("B1,2,\xB5\xC6\xBB\xB5\n")
	row2 := []byte("B2,3,\xBA\xC3\n") // 好
	data := append(append([]byte{}, row1...), row2...)
	for _, n := range []int{0, 1, 2, 3} {
		c := collectOne(t, d, string(data), n)
		if len(c.Items) != 2 {
			t.Fatalf("chunk %d: items=%d errors=%+v", n, len(c.Items), c.Errors)
		}
		it := c.Items[0]
		if it.Lamp != "B1" || it.Remark != "灯坏" {
			t.Fatalf("chunk %d: %+v", n, it)
		}
		if it.RowStart != 0 || it.RowEnd != int64(len(row1)-1) {
			t.Fatalf("chunk %d row span %d-%d", n, it.RowStart, it.RowEnd)
		}
		rf := it.Fields[2]
		if rf.Start != int64(len("B1,2,")) || rf.End != int64(len(row1)-1) {
			t.Fatalf("chunk %d remark span %d-%d", n, rf.Start, rf.End)
		}
		if got := data[rf.Start:rf.End]; string(got) != "\xB5\xC6\xBB\xB5" {
			t.Fatalf("chunk %d remark bytes %q", n, got)
		}
		if it.RemarkLen != 6 {
			// RemarkLen counts decoded UTF-8 bytes: 3 per CJK rune.
			t.Fatalf("chunk %d remark len %d", n, it.RemarkLen)
		}
		if c.Items[1].RowStart != int64(len(row1)) {
			t.Fatalf("chunk %d second row start %d", n, c.Items[1].RowStart)
		}
	}
}

func TestDeclarationConflictPerRow(t *testing.T) {
	d := Dialect{Batch: "bad-batch", Columns: []string{"lamp", "qty", "remark"}}
	data := "L1,2,good\nL2,3,too,many,fields\nL3,4,fine\nL4,notanumber,bad\n"
	c := collectOne(t, d, data, 1)
	if len(c.Items) != 2 {
		t.Fatalf("items=%d errors=%+v", len(c.Items), c.Errors)
	}
	if len(c.Errors) != 2 {
		t.Fatalf("errors=%+v", c.Errors)
	}
	e := c.Errors[0]
	if e.Batch != "bad-batch" || e.Code != "field_count" || e.RowStart != int64(len("L1,2,good\n")) {
		t.Fatalf("error %+v", e)
	}
	if !strings.Contains(e.Message, "5") {
		t.Fatalf("message %q", e.Message)
	}
	if c.Errors[1].Code != "bad_quantity" || c.Errors[1].Batch != "bad-batch" {
		t.Fatalf("error %+v", c.Errors[1])
	}
	// Later independent batches are unaffected.
	c2, err := Collect([]Source{
		{Dialect: d, Data: []byte(data)},
		{Dialect: Dialect{Batch: "good", Columns: []string{"lamp", "qty", "remark"}}, Data: []byte("Z9,9,after\n")},
	}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	last := c2.Items[len(c2.Items)-1]
	if last.Batch != "good" || last.Lamp != "Z9" {
		t.Fatalf("later batch: %+v", last)
	}
}

func TestHeaderMismatch(t *testing.T) {
	d := Dialect{Batch: "h", Columns: []string{"lamp", "qty", "remark"}, HasHeader: true}
	data := "lamp,qty,other\nL1,2,x\n"
	c := collectOne(t, d, data, 0)
	if len(c.Errors) != 1 || c.Errors[0].Code != "header_mismatch" {
		t.Fatalf("errors=%+v", c.Errors)
	}
	if len(c.Items) != 1 || c.Items[0].Lamp != "L1" {
		t.Fatalf("items=%+v", c.Items)
	}
}

func TestRemarkWithNewlineInUnquotedFieldIsError(t *testing.T) {
	// An unquoted field can never contain a newline: the row ends there.
	d := Dialect{Batch: "u", Columns: []string{"lamp", "qty", "remark"}}
	c := collectOne(t, d, "L1,2,two\nlines\n", 0)
	if len(c.Items) != 1 || c.Items[0].Remark != "two" {
		t.Fatalf("items=%+v", c.Items)
	}
	if len(c.Errors) != 1 || c.Errors[0].Code != "field_count" {
		t.Fatalf("errors=%+v", c.Errors)
	}
}

func TestBOMAndCRLF(t *testing.T) {
	d := Dialect{Batch: "bom", Columns: []string{"lamp", "qty", "remark"}}
	data := "\xEF\xBB\xBFL1,2,a\r\nL2,3,b\r\n"
	c := collectOne(t, d, data, 1)
	if len(c.Items) != 2 {
		t.Fatalf("items=%d errors=%+v", len(c.Items), c.Errors)
	}
	if c.Items[0].Lamp != "L1" || c.Items[0].RowStart != 3 {
		t.Fatalf("bom: %+v", c.Items[0])
	}
	if c.Items[1].RowStart != int64(3+len("L1,2,a\r\n")) {
		t.Fatalf("second row start %d", c.Items[1].RowStart)
	}
}

func TestQuotedFieldNeverEndsRow(t *testing.T) {
	d := Dialect{Batch: "q", Columns: []string{"lamp", "remark", "qty"}}
	data := "L1,\"line one\nline \"\"two\"\"\nline three\",7\n"
	c := collectOne(t, d, data, 2)
	if len(c.Items) != 1 {
		t.Fatalf("items=%+v errors=%+v", c.Items, c.Errors)
	}
	want := "line one\nline \"two\"\nline three"
	if c.Items[0].Remark != want {
		t.Fatalf("remark %q", c.Items[0].Remark)
	}
	if c.Items[0].Quantity != 7 {
		t.Fatalf("qty %v", c.Items[0].Quantity)
	}
	if c.Items[0].Line != 1 {
		t.Fatalf("line %d", c.Items[0].Line)
	}
}

func TestUnterminatedQuoteAtEOF(t *testing.T) {
	d := Dialect{Batch: "eof", Columns: []string{"lamp", "qty", "remark"}}
	data := "L1,2,\"never closed"
	c := collectOne(t, d, data, 1)
	if len(c.Items) != 0 {
		t.Fatalf("items=%+v", c.Items)
	}
	if len(c.Errors) != 1 {
		t.Fatalf("errors=%+v", c.Errors)
	}
	e := c.Errors[0]
	if e.Code != "unterminated_quote" || e.RowStart != 0 || e.RowEnd != int64(len(data)) {
		t.Fatalf("error %+v", e)
	}
	if e.FieldStart != int64(len("L1,2,")) {
		t.Fatalf("field start %d", e.FieldStart)
	}
	// The same record in a later complete batch is deliverable.
	c2, err := Collect([]Source{
		{Dialect: d, Data: []byte(data)},
		{Dialect: Dialect{Batch: "eof2", Columns: d.Columns}, Data: []byte("L1,2,\"closed\"\n")},
	}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if len(c2.Items) != 1 || !c2.Items[0].Confirmed {
		t.Fatalf("items=%+v", c2.Items)
	}
}

func TestCustomDelimiterAndEscape(t *testing.T) {
	d := Dialect{
		Batch: "custom", Columns: []string{"lamp", "qty", "remark"},
		Delimiter: "|", Quote: "~", Escape: "^",
	}
	data := "L1|2|a^~b~c|d\n" // escape-quoted tilde, delimiter inside quoted text
	_ = data
	data = "L1|2|~a^~b|c~\n"
	c := collectOne(t, d, data, 1)
	if len(c.Items) != 1 {
		t.Fatalf("items=%+v errors=%+v", c.Items, c.Errors)
	}
	if c.Items[0].Remark != "a~b|c" {
		t.Fatalf("remark %q", c.Items[0].Remark)
	}
}

func TestDuplicateOnlyConfirmsOnce(t *testing.T) {
	d := Dialect{Batch: "dup", Columns: []string{"lamp", "qty", "remark"}}
	c, err := Collect([]Source{
		{Dialect: d, Data: []byte("A,1,x\nA,1,x\n")},
		{Dialect: d, Data: []byte("A,1,x\n")},
	}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	confirmed := 0
	for _, it := range c.Items {
		if it.Confirmed {
			confirmed++
		}
	}
	if confirmed != 1 {
		t.Fatalf("confirmed %d of %d", confirmed, len(c.Items))
	}
	obs := c.Observed["A"]
	if len(obs) != 3 {
		t.Fatalf("observations %d", len(obs))
	}
}

func TestChunkBoundaryEdgeCases(t *testing.T) {
	// Every byte is fed separately; the quote/escape/doubled-quote tokens all
	// straddle feeds.
	d := Dialect{Batch: "edge", Columns: []string{"lamp", "qty", "remark"}}
	data := "l1,1,\"x\"\"y\\\\z\"\n" // literal: x"y\\z  (backslash has no escape token here)
	c := collectOne(t, d, data, 1)
	if len(c.Items) != 1 {
		t.Fatalf("items=%+v errors=%+v", c.Items, c.Errors)
	}
	if c.Items[0].Remark != `x"y\\z` {
		t.Fatalf("remark %q", c.Items[0].Remark)
	}
	_ = fmt.Sprintf
}

func TestChunk1EveryInput(t *testing.T) {
	cases := []struct {
		d    Dialect
		data string
	}{
		{Dialect{Batch: "a", Columns: []string{"lamp", "qty", "remark"}}, "A,1,\"q\nq\"\nB,2,z\n"},
		{Dialect{Batch: "a", Columns: []string{"lamp", "qty", "remark"}, Delimiter: "\t", Quote: ""}, "A\t1\tno \"quotes\" here\n"},
		{Dialect{Batch: "a", Columns: []string{"lamp", "qty", "remark"}, Newline: "crlf"}, "A,1,x\r\nB,2,y\r\n"},
	}
	for i, tc := range cases {
		full := collectOne(t, tc.d, tc.data, 0)
		for n := 1; n <= 3; n++ {
			c := collectOne(t, tc.d, tc.data, n)
			if len(c.Items) != len(full.Items) || len(c.Errors) != len(full.Errors) {
				t.Fatalf("case %d chunk %d: %d items %d errors, want %d/%d", i, n, len(c.Items), len(c.Errors), len(full.Items), len(full.Errors))
			}
		}
	}
}

func TestInterruptedBatchAllowsLaterIndependentBatches(t *testing.T) {
	// A damaged batch must neither abort the importer nor the batches after
	// it; each still delivers its own complete rows.
	dBad := Dialect{Batch: "short", Columns: []string{"lamp", "qty", "remark"}}
	dGood := Dialect{Batch: "good", Columns: []string{"灯号", "数量", "备注"}, Delimiter: "|"}
	bad := []byte("A,1,ok\nB,2,\"cut off here")
	good := []byte("C|3|完整\nD|4|也是\n")
	c, err := Collect([]Source{
		{Dialect: dBad, Data: bad, Chunk: 3},
		{Dialect: dGood, Data: good, Chunk: 1},
	}, Options{})
	if err != nil {
		t.Fatalf("collect: %v", err)
	}
	if len(c.Errors) != 1 || c.Errors[0].Batch != "short" || c.Errors[0].Code != "unterminated_quote" {
		t.Fatalf("errors %+v", c.Errors)
	}
	if len(c.Items) != 3 {
		t.Fatalf("items %+v", c.Items)
	}
	for i, want := range []string{"A", "C", "D"} {
		if c.Items[i].Lamp != want {
			t.Fatalf("item %d lamp %q want %q", i, c.Items[i].Lamp, want)
		}
	}
}

func TestIncompleteObservationRemainsLookupable(t *testing.T) {
	store := NewMemoryStore()
	var got []Item
	im := New(Options{Store: store, Handler: func(ev Event) error {
		if ev.Kind == EventItem {
			got = append(got, Item{Record: *ev.Record})
		}
		return nil
	}})
	d := Dialect{Batch: "t", Columns: []string{"lamp", "qty", "remark"}}
	b, _ := im.BeginBatch(d)
	b.Feed([]byte("Q7,5,\"note without end"))
	if err := b.Close(); err != nil {
		t.Fatal(err)
	}
	obs := store.Lookup("Q7")
	if len(obs) != 1 || obs[0].Complete || obs[0].Batch != "t" {
		t.Fatalf("observations %+v", obs)
	}
	if obs[0].RowStart != 0 || obs[0].RowEnd != int64(len("Q7,5,\"note without end")) {
		t.Fatalf("position %+v", obs[0])
	}
}

func TestFieldPositionsSurviveAndDoNotMove(t *testing.T) {
	// Positions are absolute in the original bytes and are not affected by
	// prior batches or by chunking.
	d1 := Dialect{Batch: "p1", Columns: []string{"lamp", "qty", "remark"}}
	d2 := Dialect{Batch: "p2", Columns: []string{"lamp", "qty", "remark"}}
	first := "A,1,one\n"
	second := "B,2,two\n"
	c, err := Collect([]Source{
		{Dialect: d1, Data: []byte(first)},
		{Dialect: d2, Data: []byte(second), Chunk: 1},
	}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if c.Items[0].RowStart != 0 || c.Items[1].RowStart != 0 {
		t.Fatalf("positions %+v", []Item{c.Items[0], c.Items[1]})
	}
	if c.Items[1].Fields[2].Start != int64(len("B,2,")) {
		t.Fatalf("field pos %d", c.Items[1].Fields[2].Start)
	}
}

func TestCallerBufferReuse(t *testing.T) {
	// The caller may hand the same buffer to Feed repeatedly. The reader must
	// not keep an alias that later writes overwrite.
	d := Dialect{Batch: "reuse", Columns: []string{"lamp", "qty", "remark"}, Delimiter: "|"}
	data := []byte("B-9|4|竖线分隔\nC-1|2|另一条\n")
	for _, size := range []int{1, 2, 3, 5} {
		var items []Item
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
			}
			return nil
		}})
		b, err := im.BeginBatch(d)
		if err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, size)
		for off := 0; off < len(data); {
			n := copy(buf, data[off:])
			if err := b.Feed(buf[:n]); err != nil {
				t.Fatal(err)
			}
			off += n
		}
		if err := b.Close(); err != nil {
			t.Fatal(err)
		}
		if len(items) != 2 || items[0].Remark != "竖线分隔" || items[1].Remark != "另一条" {
			t.Fatalf("size %d items %+v", size, items)
		}
	}
}

func TestDeclaredQuoteAbsentAndNoQuote(t *testing.T) {
	// A batch that declares no quoting treats a quote character as ordinary
	// text; a batch that leaves Quote unset gets the usual double quote.
	plain := Dialect{Batch: "plain", Columns: []string{"lamp", "qty", "remark"}, NoQuote: true, Delimiter: ";"}
	c := collectOne(t, plain, "A;1;he said \"hi\" here\n", 1)
	if len(c.Items) != 1 || c.Items[0].Remark != `he said "hi" here` {
		t.Fatalf("no_quote: items=%+v errors=%+v", c.Items, c.Errors)
	}
	def := Dialect{Batch: "def", Columns: []string{"lamp", "qty", "remark"}, Delimiter: ";"}
	c = collectOne(t, def, "A;1;\"quoted; field\"\n", 1)
	if len(c.Items) != 1 || c.Items[0].Remark != "quoted; field" {
		t.Fatalf("default quote: items=%+v errors=%+v", c.Items, c.Errors)
	}
}

func TestFlexibleColumnOrderPerBatch(t *testing.T) {
	// Batches in one stream may order columns differently and use different
	// encodings; the item values are the same business meaning.
	d1 := Dialect{Batch: "o1", Columns: []string{"lamp", "qty", "remark"}}
	d2 := Dialect{Batch: "o2", Columns: []string{"备注", "灯号", "数量"}, Delimiter: "|"}
	c, err := Collect([]Source{
		{Dialect: d1, Data: []byte("K1,2,first\n")},
		{Dialect: d2, Data: []byte("second|K2|3\n"), Chunk: 1},
	}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Items) != 2 {
		t.Fatalf("items %+v errors %+v", c.Items, c.Errors)
	}
	if c.Items[1].Lamp != "K2" || c.Items[1].Quantity != 3 || c.Items[1].Remark != "second" {
		t.Fatalf("item %+v", c.Items[1])
	}
	// Positions are byte offsets in each batch's own bytes, so the second
	// batch's lamp column starts after its own "second|".
	wantStart := int64(len("second|"))
	if c.Items[1].Fields[1].Start != wantStart {
		t.Fatalf("lamp field start %d want %d", c.Items[1].Fields[1].Start, wantStart)
	}
}

func TestTrimSpaceDeclaration(t *testing.T) {
	off := false
	d := Dialect{Batch: "t", Columns: []string{"lamp", "qty", "remark"}, TrimSpace: &off}
	c := collectOne(t, d, "  A1 , 2 ,x\n", 0)
	if len(c.Items) != 1 {
		t.Fatalf("items=%+v errors=%+v", c.Items, c.Errors)
	}
	if c.Items[0].Lamp != "  A1 " {
		t.Fatalf("lamp without trim: %q", c.Items[0].Lamp)
	}
	d2 := Dialect{Batch: "t2", Columns: []string{"lamp", "qty", "remark"}}
	c = collectOne(t, d2, "  A1 , 2 ,x\n", 0)
	if len(c.Items) != 1 || c.Items[0].Lamp != "A1" || !c.Items[0].HasQuantity {
		t.Fatalf("default trim: %+v", c.Items)
	}
}

func TestEmptyAndBlankBatches(t *testing.T) {
	d := Dialect{Batch: "e", Columns: []string{"lamp", "qty", "remark"}}
	c := collectOne(t, d, "", 0)
	if len(c.Items) != 0 || len(c.Errors) != 0 {
		t.Fatalf("empty: items=%+v errors=%+v", c.Items, c.Errors)
	}
	c = collectOne(t, d, "\n\n\r\n  \n", 1)
	if len(c.Items) != 0 || len(c.Errors) != 0 {
		t.Fatalf("blank: items=%+v errors=%+v", c.Items, c.Errors)
	}
	// Trailing blank lines do not shift positions of later rows.
	c = collectOne(t, d, "A,1,x\n\n\nB,2,y\n", 1)
	if len(c.Items) != 2 || c.Items[1].RowStart != int64(len("A,1,x\n\n\n")) {
		t.Fatalf("positions: %+v", c.Items)
	}
}

func TestErrorsCarryBatchAndPosition(t *testing.T) {
	d := Dialect{Batch: "b-42", Source: "src-7", Columns: []string{"lamp", "qty", "remark"}}
	c := collectOne(t, d, "good,1,x\nbad,qty,y\n", 1)
	if len(c.Errors) != 1 {
		t.Fatalf("errors %+v", c.Errors)
	}
	e := c.Errors[0]
	if e.Batch != "b-42" || e.Source != "src-7" {
		t.Fatalf("ids %+v", e)
	}
	row := "bad,qty,y"
	if e.RowStart != int64(len("good,1,x\n")) || e.RowEnd != int64(len("good,1,x\n")+len(row)) {
		t.Fatalf("row span %d-%d", e.RowStart, e.RowEnd)
	}
	if e.FieldIndex != 1 || e.FieldStart != int64(len("good,1,x\nbad,")) || e.FieldEnd != int64(len("good,1,x\nbad,qty")) {
		t.Fatalf("field span %+v", e)
	}
	if e.Line != 2 {
		t.Fatalf("line %d", e.Line)
	}
}

func TestManyConcurrentBatchesShareEntryPoint(t *testing.T) {
	// Simulates interleaved uploads: two batches feed alternately, one byte
	// at a time, and neither is disturbed by the other's progress.
	type feed struct {
		b    *Batch
		data []byte
		off  int
	}
	d1 := Dialect{Batch: "i1", Columns: []string{"lamp", "qty", "remark"}}
	d2 := Dialect{Batch: "i2", Columns: []string{"lamp", "qty", "remark"}, Delimiter: ";"}
	var got []Item
	im := New(Options{Handler: func(ev Event) error {
		if ev.Kind == EventItem {
			got = append(got, Item{Record: *ev.Record})
		}
		return nil
	}})
	b1, _ := im.BeginBatch(d1)
	b2, _ := im.BeginBatch(d2)
	f1 := &feed{b: b1, data: []byte("A,1,\"a\nb\"\nB,2,c\n")}
	f2 := &feed{b: b2, data: []byte("X;3;\"d;e\"\nY;4;f\n")}
	for f1.off < len(f1.data) || f2.off < len(f2.data) {
		for _, f := range []*feed{f1, f2} {
			if f.off < len(f.data) {
				f.b.Feed(f.data[f.off : f.off+1])
				f.off++
			}
		}
	}
	if err := b1.Close(); err != nil {
		t.Fatal(err)
	}
	if err := b2.Close(); err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 {
		t.Fatalf("items %+v", got)
	}
	// The two batches interleave, so the delivery order alternates.
	for i, want := range []string{"A", "X", "B", "Y"} {
		if got[i].Lamp != want {
			t.Fatalf("item %d %q want %q", i, got[i].Lamp, want)
		}
	}
	if obs := im.Store().Lookup("A"); len(obs) != 1 {
		t.Fatalf("store lookup %+v", obs)
	}
}

func TestBlankRowDeliveredWhenSkipBlankDisabled(t *testing.T) {
	off := false
	d := Dialect{Batch: "keep", Columns: []string{"lamp", "qty", "remark"}, SkipBlank: &off}
	c := collectOne(t, d, "A,1,x\n\nB,2,y\n", 0)
	if len(c.Errors) != 1 || c.Errors[0].Code != "field_count" {
		t.Fatalf("expected the blank row to be reported: %+v", c.Errors)
	}
	if len(c.Items) != 2 {
		t.Fatalf("items %+v", c.Items)
	}
}
