package transitstore

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
)

// Receipt 是一次成功发布的回执。
//
// Fingerprint 是提交帧规范字节的 SHA256 摘要：重开库后用同一提交帧
// 重算应得到完全一致的摘要，可用来核对“重开结果与成功发布回执对应”。
type Receipt struct {
	Revision    uint64
	BaseRev     uint64
	ChangeCount int
	TxnID       [16]byte
	Fingerprint string
}

func (r Receipt) fingerprint(pl commitPayload) string {
	sum := sha256.Sum256(mustJSON(pl))
	return hex.EncodeToString(sum[:])
}

// VerifyReceipt 在重开后的库上核对回执：修订存在、内容摘要一致。
func (db *DB) VerifyReceipt(want Receipt) error {
	db.mu.RLock()
	defer db.mu.RUnlock()
	pl, ok := db.commits[want.Revision]
	if !ok {
		return fmt.Errorf("%w: rev %d has no commit record", ErrRevisionNotFound, want.Revision)
	}
	got := Receipt{Revision: pl.Revision}.fingerprint(pl)
	if got != want.Fingerprint {
		return fmt.Errorf("%w: receipt fingerprint mismatch on rev %d", ErrCorrupt, pl.Revision)
	}
	return nil
}
