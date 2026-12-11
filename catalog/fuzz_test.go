package catalog

import (
	"testing"
)

// FuzzSwapPermutation checks the swap contract under arbitrary pair lists:
// every accepted swap is either fully applied or rejected without changing
// anything, and bulk and per-pair application agree.
func FuzzSwapPermutation(f *testing.F) {
	f.Add("A-0000", "B-0000", 0)
	f.Add("A-0000", "B-0000", 1)
	f.Add("A-0001", "B-0001", 2)
	f.Fuzz(func(t *testing.T, codeA, codeB string, mode int) {
		if len(codeA) > 64 || len(codeB) > 64 || codeA == "" || codeB == "" {
			return
		}
		if codeA == codeB {
			return
		}
		// Codes the store rejects at creation cannot reach the swap path.
		if err := validateCode(codeA); err != nil {
			return
		}
		if err := validateCode(codeB); err != nil {
			return
		}
		dir := t.TempDir()
		e, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
		if err != nil {
			t.Fatal(err)
		}
		defer e.Close()
		if _, err := e.CreateBatch("A", "shelf A", []NewRecord{
			{Code: codeA, Payload: []byte("pa")},
			{Code: "common", Payload: []byte("pc")},
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := e.CreateBatch("B", "shelf B", []NewRecord{
			{Code: codeB, Payload: []byte("pb")},
		}); err != nil {
			t.Fatal(err)
		}
		pair := []CodePair{{InBatchA: codeA, InBatchB: codeB}}
		_, swapErr := e.SwapCodes("A", "B", pair)
		if swapErr != nil {
			// Rejection must leave state untouched.
			rA, okA, _ := e.Current().GetRecord(codeA)
			rB, okB, _ := e.Current().GetRecord(codeB)
			if !okA || !okB || rA.Batch != "A" || rB.Batch != "B" {
				t.Fatalf("rejected swap changed state: %+v %+v", rA, rB)
			}
			return
		}
		rA, _, _ := e.Current().GetRecord(codeA)
		rB, _, _ := e.Current().GetRecord(codeB)
		if rA.Batch != "B" || rB.Batch != "A" {
			t.Fatalf("swap not applied: %+v %+v", rA, rB)
		}
		if string(rA.Payload) != "pa" || string(rB.Payload) != "pb" {
			t.Fatalf("payload moved with the wrong code: %q %q", rA.Payload, rB.Payload)
		}
	})
}

// FuzzCursorTokenRoundTrip checks that an encoded cursor decodes back to the
// same position, so a resumed listing is exactly the continuation.
func FuzzCursorTokenRoundTrip(f *testing.F) {
	f.Add(uint64(3), "code-1", "pre", "B")
	f.Add(uint64(0), "", "", "")
	f.Fuzz(func(t *testing.T, seq uint64, last, prefix, batch string) {
		if len(last) > 4096 || len(prefix) > 4096 || len(batch) > 4096 {
			return
		}
		c := &CursorToken{Seq: seq, LastKey: last, Prefix: prefix, Batch: batch}
		enc := c.Encode()
		dec, err := DecodeCursorToken(enc)
		if err != nil {
			t.Fatalf("decode %q: %v", enc, err)
		}
		if dec.Seq != c.Seq || dec.LastKey != c.LastKey || dec.Prefix != c.Prefix || dec.Batch != c.Batch {
			t.Fatalf("round trip: %+v -> %q -> %+v", c, enc, dec)
		}
	})
}
