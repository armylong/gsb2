package handoff

import (
	"os"
	"path/filepath"
	"strconv"
)

func writeFileSync(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return nil
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	err = d.Sync()
	// 部分文件系统不支持目录 fsync（EINVAL）；这不影响数据正确性。
	if pe, ok := err.(*os.PathError); ok && pe.Err != nil && pe.Err.Error() == "invalid argument" {
		return nil
	}
	return err
}

func pad6(n int) string {
	s := strconv.Itoa(n)
	if n < 0 {
		s = "0"
	}
	for len(s) < 6 {
		s = "0" + s
	}
	return s
}

func snapFileName(slot int) string { return snapPrefix + pad6(slot+1) }

func fileSize(path string) int64 {
	if st, err := os.Stat(path); err == nil {
		return st.Size()
	}
	return 0
}

func removeTemps(dir string) {
	if m, _ := filepath.Glob(filepath.Join(dir, "*"+snapTmpSuffix)); m != nil {
		for _, f := range m {
			os.Remove(f)
		}
	}
}
