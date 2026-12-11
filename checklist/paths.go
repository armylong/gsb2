package checklist

import (
	"os"
	"path/filepath"
)

const (
	lockFileName     = "LOCK"
	manifestFileName = "MANIFEST"
	dataWALName      = "data.wal"
	ledgerWALName    = "ledger.wal"
	tmpDirName       = "tmp"
)

func syncDir(dir string) {
	d, err := os.Open(dir)
	if err != nil {
		return
	}
	_ = d.Sync()
	_ = d.Close()
}

func manifestPath(dir string) string  { return filepath.Join(dir, manifestFileName) }
func dataWALPath(dir string) string   { return filepath.Join(dir, dataWALName) }
func ledgerWALPath(dir string) string { return filepath.Join(dir, ledgerWALName) }
