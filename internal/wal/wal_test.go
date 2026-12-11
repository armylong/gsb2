package wal

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestFrameRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "wal.log")
	w, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	frames := []Frame{
		{Type: TypeBegin, TxnID: 1},
		{Type: TypePut, TxnID: 1, Seq: 5, Payload: []byte("hello-revision")},
		{Type: TypeCommit, TxnID: 1, Seq: 5},
	}
	for _, f := range frames {
		if err := w.Append(f); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Sync(); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	r, err := NewReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	for i, want := range frames {
		got, err := r.Next()
		if err != nil {
			t.Fatalf("frame %d: %v", i, err)
		}
		if got.Type != want.Type || got.TxnID != want.TxnID || got.Seq != want.Seq ||
			string(got.Payload) != string(want.Payload) {
			t.Fatalf("frame %d mismatch: got %+v want %+v", i, *got, want)
		}
	}
	if _, err := r.Next(); !errors.Is(err, io.EOF) {
		t.Fatalf("expected EOF, got %v", err)
	}
}

func TestTornAndZeroTail(t *testing.T) {
	path := filepath.Join(t.TempDir(), "wal.log")
	w, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Append(Frame{Type: TypeCommit, TxnID: 1, Seq: 1}); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	// A pure zero-filled final page (no frame magic) reads as a zero tail.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(make([]byte, 8192)); err != nil {
		t.Fatal(err)
	}
	f.Close()

	r, err := NewReader(path)
	if err != nil {
		t.Fatal(err)
	}
	good, err := r.Next()
	if err != nil || good.Type != TypeCommit {
		t.Fatalf("good frame lost: %v %v", good, err)
	}
	_, err = r.Next()
	te, ok := IsTorn(err)
	if !ok {
		t.Fatalf("expected torn tail, got %v", err)
	}
	if te.Reason != TailZeroFilled {
		t.Fatalf("expected zero-filled reason, got %s", te.Reason)
	}
	if te.LastGoodOffset <= 0 || te.GarbageBytes != 8192 {
		t.Fatalf("bad boundary: %+v", te)
	}
	r.Close()

	// Truncating at the good offset yields a clean, fully-readable log.
	if err := os.Truncate(path, te.LastGoodOffset); err != nil {
		t.Fatal(err)
	}
	r2, err := NewReader(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r2.Next(); err != nil {
		t.Fatal(err)
	}
	if _, err := r2.Next(); !errors.Is(err, io.EOF) {
		t.Fatalf("clean tail should EOF, got %v", err)
	}
	r2.Close()
}

func TestPartialFrameTail(t *testing.T) {
	path := filepath.Join(t.TempDir(), "wal.log")
	w, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Append(Frame{Type: TypeCommit, TxnID: 1, Seq: 1}); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	// A few stray bytes that begin a frame but never complete it.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte{'R', 'L', 'W', 'F', TypePut, 1, 2, 3}); err != nil {
		t.Fatal(err)
	}
	f.Close()

	r, err := NewReader(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.Next(); err != nil {
		t.Fatal(err)
	}
	_, err = r.Next()
	te, ok := IsTorn(err)
	if !ok {
		t.Fatalf("expected torn tail, got %v", err)
	}
	if te.Reason != TailTruncated && te.Reason != TailChecksum {
		t.Fatalf("unexpected reason: %s", te.Reason)
	}
}

func TestChecksumMismatch(t *testing.T) {
	path := filepath.Join(t.TempDir(), "wal.log")
	w, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Append(Frame{Type: TypeCommit, TxnID: 9, Seq: 9}); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	// Flip a payload byte inside the frame (after the 25-byte header).
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	data[headerLen] ^= 0xFF
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	r, err := NewReader(path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = r.Next()
	te, ok := IsTorn(err)
	if !ok || te.Reason != TailChecksum {
		t.Fatalf("expected checksum tear, got %v", err)
	}
}
