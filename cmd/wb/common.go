package main

import (
	"flag"
	"fmt"
	"strconv"
	"strings"

	"weighbatch/internal/store"
)

// openStore 解析公共参数并打开存储(打开即执行崩溃恢复)。
func openStore(fs *flag.FlagSet, args []string) (*store.Store, *string, *bool, error) {
	dataDir, asJSON := commonFlags(fs)
	if err := parseArgs(fs, args); err != nil {
		return nil, nil, nil, err
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return nil, nil, nil, err
	}
	return st, dataDir, asJSON, nil
}

// parseArgs 解析命令行参数, 允许位置参数与 flag 任意交错
// (例如 `wb batch show B001 --data D` 与 `wb batch show --data D B001` 等价)。
// 标准库 flag 在遇到第一个位置参数后会停止解析, 这里先把 flag 令牌前移再解析。
func parseArgs(fs *flag.FlagSet, args []string) error {
	boolFlags := map[string]bool{}
	fs.VisitAll(func(f *flag.Flag) {
		if b, ok := f.Value.(interface{ IsBoolFlag() bool }); ok && b.IsBoolFlag() {
			boolFlags[f.Name] = true
		}
	})

	flagTokens := make([]string, 0, len(args))
	positionals := make([]string, 0, len(args))
	i := 0
	for i < len(args) {
		a := args[i]
		switch {
		case a == "--":
			positionals = append(positionals, args[i+1:]...)
			i = len(args)
		case strings.HasPrefix(a, "--") || (strings.HasPrefix(a, "-") && len(a) > 1):
			body := strings.TrimLeft(a, "-")
			name := body
			eq := strings.IndexByte(body, '=')
			hasEq := eq >= 0
			if eq >= 0 {
				name = body[:eq]
			}
			flagTokens = append(flagTokens, a)
			// 非布尔 flag 若不是 --name=value 形式, 下一个参数是它的值。
			if !hasEq && !boolFlags[name] && i+1 < len(args) {
				i++
				flagTokens = append(flagTokens, args[i])
			}
			i++
		default:
			positionals = append(positionals, a)
			i++
		}
	}
	return fs.Parse(append(flagTokens, positionals...))
}

func parseValue(s string) (float64, error) {
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return 0, fmt.Errorf("数值 %q 无法解析: %w", s, err)
	}
	return v, nil
}

// formatFloatCLI 以最短可复现形式输出浮点。
func formatFloatCLI(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}
