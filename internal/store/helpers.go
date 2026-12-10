package store

import (
	"encoding/json"
	"os"

	"weighbatch/internal/wal"
)

func readFile(path string) ([]byte, error) { return os.ReadFile(path) }

func jsonUnmarshal(data []byte, v any) error { return json.Unmarshal(data, v) }

func scanWAL(path string) (wal.ScanResult, error) { return wal.Scan(path) }
