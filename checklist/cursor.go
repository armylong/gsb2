package checklist

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
)

// cursorPayload is the opaque, version-bound keyset continuation token.
type cursorPayload struct {
	V  string `json:"v"`  // version id
	A  string `json:"a"`  // canonical key of the last emitted row (exclusive)
	S  uint64 `json:"s"`  // version anchor seq
	Sc string `json:"sc"` // scope prefix ("" for whole key space)
}

const cursorPrefix = "ac1."

func encodeCursor(p cursorPayload) string {
	b, err := json.Marshal(p)
	if err != nil {
		panic(err)
	}
	return cursorPrefix + base64.RawURLEncoding.EncodeToString(b)
}

func decodeCursor(token string) (cursorPayload, error) {
	var p cursorPayload
	if len(token) <= len(cursorPrefix) || token[:len(cursorPrefix)] != cursorPrefix {
		return p, fmt.Errorf("%w: bad token prefix", ErrBadCursor)
	}
	raw, err := base64.RawURLEncoding.DecodeString(token[len(cursorPrefix):])
	if err != nil {
		return p, fmt.Errorf("%w: base64: %v", ErrBadCursor, err)
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, fmt.Errorf("%w: json: %v", ErrBadCursor, err)
	}
	if p.V == "" || p.A == "" {
		return p, fmt.Errorf("%w: missing version or anchor key", ErrBadCursor)
	}
	return p, nil
}
