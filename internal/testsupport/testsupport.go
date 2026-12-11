// Package testsupport 提供各包测试共用的仓库路径与参数加载辅助。
package testsupport

import (
	"path/filepath"
	"runtime"
	"testing"

	"pumprisk/internal/model"
)

// RepoRoot 返回仓库根目录（本文件位于 <root>/internal/testsupport/）。
func RepoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("无法获取调用位置")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", ".."))
}

// ParamsPath 返回指定参数文件的绝对路径。
func ParamsPath(t *testing.T, name string) string {
	t.Helper()
	return filepath.Join(RepoRoot(t), "config", name)
}

// LoadParams 加载 config 下的参数文件。
func LoadParams(t *testing.T, name string) *model.Params {
	t.Helper()
	p, err := model.Load(ParamsPath(t, name))
	if err != nil {
		t.Fatalf("加载参数 %s: %v", name, err)
	}
	return p
}

// DefaultParams 加载固定默认参数。
func DefaultParams(t *testing.T) *model.Params {
	t.Helper()
	return LoadParams(t, "model_params.json")
}

// AltParams 加载更换后的第二套参数。
func AltParams(t *testing.T) *model.Params {
	t.Helper()
	return LoadParams(t, "model_params_alt.json")
}
