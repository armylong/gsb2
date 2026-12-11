package sstable

import (
	"encoding/binary"
	"hash/crc32"
	"os"
	"path/filepath"
)

var crcTable = crc32.MakeTable(crc32.IEEE)

func crc32Block(b []byte) []byte {
	var out [4]byte
	binary.BigEndian.PutUint32(out[:], crc32.Checksum(b, crcTable))
	return out[:]
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// SyncParent fsyncs the directory containing path, required after renames.
func SyncParent(path string) error { return syncDir(filepath.Dir(path)) }
