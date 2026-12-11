package lamp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
)

// Source is one batch to read: its declaration and the bytes. For streaming
// use, open a Batch and Feed it instead.
type Source struct {
	Dialect Dialect
	Data    []byte
	// Chunk, when positive, feeds the data in chunks of this size. It exists
	// so a caller can exercise the split-independence contract.
	Chunk int
}

// Collect reads every source through one Importer and returns the items, the
// errors and the provenance of every observed business key.
//
// Collect retains the remark text of every delivered item, so it is meant for
// modest inputs and for verification. Use New with a Handler and a store for
// inputs where the caller keeps its own results.
func Collect(sources []Source, opts Options) (*Collected, error) {
	out := &Collected{Observed: make(map[string][]Observation)}
	var pair int64
	var pieces []byte

	handler := opts.Handler
	opts.Handler = func(ev Event) error {
		switch ev.Kind {
		case EventPairData:
			if ev.PairIdx != pair {
				pair, pieces = ev.PairIdx, pieces[:0]
			}
			pieces = append(pieces, ev.Data...)
		case EventItem:
			it := Item{Record: *ev.Record}
			if pair == ev.PairIdx {
				it.Remark = string(pieces)
			}
			out.Items = append(out.Items, it)
			pair, pieces = 0, pieces[:0]
		case EventError:
			out.Errors = append(out.Errors, *ev.Err)
			pair, pieces = 0, pieces[:0]
		}
		if handler != nil {
			return handler(ev)
		}
		return nil
	}
	im := New(opts)
	for i := range sources {
		s := &sources[i]
		b, err := im.BeginBatch(s.Dialect)
		if err != nil {
			out.Errors = append(out.Errors, ErrorInfo{
				Batch: s.Dialect.Batch, Source: sourceOf(s.Dialect),
				Code: "declaration", Message: err.Error(),
			})
			continue
		}
		data := s.Data
		if len(data) == 0 {
			if err := b.Close(); err != nil {
				return nil, err
			}
			continue
		}
		chunk := s.Chunk
		if chunk <= 0 {
			chunk = len(data)
		}
		for off := 0; off < len(data); off += chunk {
			end := off + chunk
			if end > len(data) {
				end = len(data)
			}
			if err := b.Feed(data[off:end]); err != nil {
				return nil, err
			}
		}
		if err := b.Close(); err != nil {
			return nil, err
		}
	}
	for _, it := range out.Items {
		if _, ok := out.Observed[it.Key]; ok {
			continue
		}
		out.Observed[it.Key] = im.store.Lookup(it.Key)
	}
	for _, obs := range allObserved(im.store) {
		if _, ok := out.Observed[obs.Key]; !ok {
			out.Observed[obs.Key] = im.store.Lookup(obs.Key)
		}
	}
	return out, nil
}

func allObserved(p Provenance) []Observation {
	if s, ok := p.(*MemoryStore); ok {
		var out []Observation
		for _, k := range s.Keys() {
			out = append(out, s.Lookup(k)...)
		}
		return out
	}
	return nil
}

// ReadBatch reads one fully-buffered batch through im.
func ReadBatch(im *Importer, d Dialect, data []byte) error {
	b, err := im.BeginBatch(d)
	if err != nil {
		return err
	}
	if err := b.Feed(data); err != nil {
		return err
	}
	return b.Close()
}

// WriteEvents writes events as JSON lines. It is a debugging aid for the
// command-line tool.
func WriteEvents(w io.Writer, events []Event) error {
	enc := json.NewEncoder(w)
	for _, ev := range events {
		row := map[string]any{
			"kind":  ev.Kind.String(),
			"batch": ev.Batch, "source": ev.Source, "index": ev.Index,
			"line": ev.Line, "row_start": ev.RowStart, "row_end": ev.RowEnd,
		}
		switch ev.Kind {
		case EventPairData:
			row["pair"] = ev.PairIdx
			row["remark_bytes"] = len(ev.Data)
		case EventPairEnd:
			row["pair"] = ev.PairIdx
			row["remark_bytes"] = ev.RemarkLen
			row["pieces"] = ev.Pieces
			row["truncated"] = ev.PairTruncated
		case EventItem:
			for k, v := range flattenRecord(ev.Record) {
				row[k] = v
			}
		case EventError:
			row["error"] = ev.Err
		}
		if err := enc.Encode(row); err != nil {
			return err
		}
	}
	return nil
}

func flattenRecord(r *Record) map[string]any {
	fields := make([]string, len(r.Fields))
	for i, f := range r.Fields {
		fields[i] = fmt.Sprintf("%s:%d-%d", f.Name, f.Start, f.End)
	}
	return map[string]any{
		"batch": r.Batch, "source": r.Source, "lamp": r.Lamp,
		"quantity": r.Quantity, "quantity_raw": r.QuantityRaw,
		"remark_bytes": r.RemarkLen, "confirmed": r.Confirmed,
		"duplicate": r.Duplicate, "key": r.Key,
		"row_start": r.RowStart, "row_end": r.RowEnd, "line": r.Line,
		"fields": fields,
	}
}

var _ = bytes.MinRead
