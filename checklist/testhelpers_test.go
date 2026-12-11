package checklist

import (
	"fmt"
	"math/rand"
	"sort"
)

func newTestRNG(seed int64) *rand.Rand { return rand.New(rand.NewSource(seed)) }

func fmtReq(wid int, id uint64) string { return fmt.Sprintf("w%d-req-%d", wid, id) }

func sortOpsBySeq(ops []overlapOp) {
	sort.Slice(ops, func(i, j int) bool { return ops[i].seq < ops[j].seq })
}
