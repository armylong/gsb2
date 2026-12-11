package lamp

import (
	"bytes"
	"strings"
	"testing"
)

func collectOne(t *testing.T, d Dialect, data string, chunk int) *Collected {
	t.Helper()
	c, err := Collect([]Source{{Dialect: d, Data: []byte(data), Chunk: chunk}}, Options{})
	if err != nil {
		t.Fatalf("collect: %v", err)
	}
	return c
}

func TestBasicCSV(t *testing.T) {
	d := Dialect{Batch: "b1", Columns: []string{"lamp", "qty", "remark"}}
	data := "L1,2,hello\nL2,3,\"two\nlines, and \"\"quotes\"\"\"\n"
	c := collectOne(t, d, data, 0)
	if len(c.Items) != 2 {
		t.Fatalf("items=%d errors=%v", len(c.Items), c.Errors)
	}
	if c.Items[0].Lamp != "L1" || c.Items[0].Quantity != 2 || c.Items[0].Remark != "hello" {
		t.Fatalf("item0: %+v", c.Items[0])
	}
	if c.Items[1].Remark != "two\nlines, and \"quotes\"" {
		t.Fatalf("item1 remark: %q", c.Items[1].Remark)
	}
	if c.Items[1].RowStart != int64(len("L1,2,hello\n")) {
		t.Fatalf("rowstart=%d", c.Items[1].RowStart)
	}
	if c.Items[1].RowEnd != int64(len(data)-1) {
		t.Fatalf("rowend=%d want %d", c.Items[1].RowEnd, len(data)-1)
	}
	// Field spans point at the original bytes: the remark field starts at its
	// opening quote and ends after its closing quote.
	rf := c.Items[1].Fields[2]
	got := data[rf.Start:rf.End]
	if got != `"two
lines, and ""quotes"""` {
		t.Fatalf("remark span %q", got)
	}
}

func TestChunkIndependence(t *testing.T) {
	d := Dialect{Batch: "b1", Columns: []string{"lamp", "qty", "remark"}}
	data := "L1,2,hello\nL2,3,\"two\nlines, and \"\"quotes\"\"\"\nL3,4,end"
	full := collectOne(t, d, data, 0)
	for _, n := range []int{1, 2, 3, 5, 7, 11} {
		c := collectOne(t, d, data, n)
		if len(c.Items) != len(full.Items) {
			t.Fatalf("chunk %d: %d items, want %d (errors %v)", n, len(c.Items), len(full.Items), c.Errors)
		}
		for i := range full.Items {
			a, b := full.Items[i], c.Items[i]
			if a.Record.Lamp != b.Record.Lamp || a.Remark != b.Remark ||
				a.RowStart != b.RowStart || a.RowEnd != b.RowEnd || a.Line != b.Line ||
				len(a.Fields) != len(b.Fields) {
				t.Fatalf("chunk %d item %d differs:\n%+v\n%+v", n, i, a, b)
			}
			for j := range a.Fields {
				if a.Fields[j] != b.Fields[j] {
					t.Fatalf("chunk %d item %d field %d differs: %+v vs %+v", n, i, j, a.Fields[j], b.Fields[j])
				}
			}
		}
		if len(c.Errors) != len(full.Errors) {
			t.Fatalf("chunk %d: %d errors, want %d", n, len(c.Errors), len(full.Errors))
		}
	}
}

func TestQuotedRemarkWithDelimiter(t *testing.T) {
	d := Dialect{Batch: "b", Columns: []string{"lamp", "remark", "qty"}}
	data := "X-1,\"a,b,c\",5\n"
	c := collectOne(t, d, data, 1)
	if len(c.Items) != 1 {
		t.Fatalf("items %d errors %v", len(c.Items), c.Errors)
	}
	if c.Items[0].Remark != "a,b,c" || c.Items[0].Quantity != 5 {
		t.Fatalf("%+v", c.Items[0])
	}
}

func TestTruncatedThenRetransmit(t *testing.T) {
	d1 := Dialect{Batch: "b1", Columns: []string{"lamp", "qty", "remark"}}
	d2 := Dialect{Batch: "b2", Source: "b1-retx", Columns: []string{"lamp", "qty", "remark"}}
	first := []byte("L1,2,ok\nL2,3,\"unfinished remark with")
	second := []byte("L1,2,ok\nL2,3,\"unfinished remark with text\"\nL3,4,new\n")
	out := &Collected{Observed: map[string][]Observation{}}
	var items []Item
	store := NewMemoryStore()
	im := New(Options{Store: store, Handler: func(ev Event) error {
		if ev.Kind == EventItem {
			items = append(items, Item{Record: *ev.Record})
		}
		return nil
	}})
	read := func(d Dialect, data []byte) {
		b, err := im.BeginBatch(d)
		if err != nil {
			t.Fatal(err)
		}
		b.Feed(data)
		if err := b.Close(); err != nil {
			t.Fatal(err)
		}
	}
	read(d1, first)
	read(d2, second)
	if len(items) != 4 {
		t.Fatalf("items=%d: %+v", len(items), items)
	}
	// b1: L1. b2: L1 duplicate, L2 (now complete), L3.
	if !items[0].Confirmed || !items[1].Duplicate || items[1].Source != "b1-retx" ||
		!items[2].Confirmed || items[2].Key != "L2" || !items[3].Confirmed {
		t.Fatalf("confirmation flags: %+v", items)
	}
	obs := store.Lookup("L2")
	if len(obs) != 2 {
		t.Fatalf("L2 observations=%d", len(obs))
	}
	if obs[0].Batch != "b1" || obs[1].Batch != "b2" {
		t.Fatalf("provenance: %+v", obs)
	}
	if obs[0].Confirmed || !obs[1].Confirmed {
		t.Fatalf("exactly one confirmation expected: %+v", obs)
	}
	_ = out
	_ = bytes.MinRead
	_ = strings.TrimSpace
}
