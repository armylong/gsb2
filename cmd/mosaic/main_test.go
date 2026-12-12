package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"mosaic/internal/mosaic"
)

// writeSmallPackage creates a tiny valid package at path using the library.
func writeSmallPackage(t *testing.T, path string) []byte {
	t.Helper()
	pkg := &mosaic.Package{Images: []*mosaic.Image{{
		Width: 2, Height: 2,
		Cells: []uint32{1, 2, 3, 4},
	}}}
	var buf bytes.Buffer
	if err := mosaic.WritePackage(&buf, pkg); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// Using -o equal to -f must be rejected before truncating the input.
func TestSamePathGuardDoesNotDestroyInput(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "self.mpk")
	original := writeSmallPackage(t, p)

	if code := run([]string{"extract", "-f", p, "-i", "1", "-o", p}); code != 1 {
		t.Fatalf("extract 同路径应退出 1，got %d", code)
	}
	after, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(after, original) {
		t.Fatal("同路径 extract 守卫未生效，输入包被破坏")
	}

	if code := run([]string{"export", "-f", p, "-o", p}); code != 1 {
		t.Fatalf("export 同路径应退出 1，got %d", code)
	}
	if code := run([]string{"verify", "-f", p, "--rewrite", p}); code != 1 {
		t.Fatalf("verify 同路径应退出 1，got %d", code)
	}

	txt := filepath.Join(dir, "in.txt")
	if err := os.WriteFile(txt, []byte("@image 2 2\n1 2\n3 4\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if code := run([]string{"import", "-i", txt, "-o", txt}); code != 1 {
		t.Fatalf("import 同路径应退出 1，got %d", code)
	}
	if got, _ := os.ReadFile(txt); !bytes.Contains(got, []byte("@image")) {
		t.Fatal("import 同路径守卫未保护输入文本")
	}
}

// --help on a subcommand exits 0 without touching files.
func TestSubcommandHelpExitZero(t *testing.T) {
	if code := run([]string{"extract", "--help"}); code != 0 {
		t.Fatalf("extract --help 应退出 0，got %d", code)
	}
	if code := run([]string{"frobnicate"}); code != 1 {
		t.Fatalf("未知子命令应退出 1，got %d", code)
	}
}
