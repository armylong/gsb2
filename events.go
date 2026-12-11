package transitstore

import "encoding/json"

// 帧载荷均使用 JSON：帧数量与总数据量相比很小，JSON 便于人工核对
// 恢复结果；大体量的业务数据全部放在 SSTable 里。

type addTablePayload struct {
	FileID     uint64 `json:"file_id"`
	File       string `json:"file"`
	MinRev     uint64 `json:"min_rev"`
	MaxRev     uint64 `json:"max_rev"`
	EntryCount uint64 `json:"entry_count"`
}

type keyRevision struct {
	Key string `json:"key"`
	Rev uint64 `json:"rev"`
}

type commitPayload struct {
	Revision    uint64        `json:"revision"`
	BaseRev     uint64        `json:"base_rev"`
	TableFileID uint64        `json:"table_file_id"`
	TableFile   string        `json:"table_file"`
	Changes     []keyRevision `json:"changes"`
	TxnID       [16]byte      `json:"txn_id"`
}

type pinPayload struct {
	Name string `json:"name"`
	Rev  uint64 `json:"rev"`
}

type unpinPayload struct {
	Name string `json:"name"`
}

type dropTablePayload struct {
	FileID uint64 `json:"file_id"`
}

type dropRevisionPayload struct {
	Revision uint64 `json:"revision"`
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

func decodeJSON[T any](b []byte) (T, error) {
	var v T
	err := json.Unmarshal(b, &v)
	return v, err
}
