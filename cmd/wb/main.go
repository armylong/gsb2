// Command wb 是本地称量批次记录工具的命令行入口。
//
// 典型流程:
//
//	wb batch create B001 --name 一号批次
//	wb reading add --batch B001 --sample S1 --value 12.34
//	wb seal B001 --key seal-1
//	wb rework B001 --reason 复测
//	wb retest --batch B001 --sample S1 --value 12.40
//	wb seal B001 --key seal-2
//	wb export B001 --version 1 --format bundle --out exports/B001-v1
//	wb verify
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"text/tabwriter"
)

var version = "1.0.0"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "错误: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		usage(os.Stdout)
		return nil
	}
	cmd := args[0]
	rest := args[1:]
	switch cmd {
	case "help", "-h", "--help":
		usage(os.Stdout)
		return nil
	case "version", "--version", "-v":
		fmt.Printf("wb %s (weighbatch)\n", version)
		return nil
	case "init":
		return cmdInit(rest)
	case "batch":
		return cmdBatch(rest)
	case "reading":
		return cmdReading(rest)
	case "retest":
		return cmdRetest(rest)
	case "readings", "ledger", "preview":
		return cmdReadings(rest, cmd == "preview" || cmd == "readings")
	case "seal":
		return cmdSeal(rest)
	case "rework":
		return cmdRework(rest)
	case "versions":
		return cmdVersions(rest)
	case "export":
		return cmdExport(rest)
	case "export-verify":
		return cmdExportVerify(rest)
	case "verify":
		return cmdVerify(rest)
	case "demo":
		return cmdDemo(rest)
	case "bench-preview":
		return cmdBenchPreview(rest)
	case "crash-run":
		return cmdCrashRun(rest)
	case "soak":
		return cmdSoak(rest)
	case "serve":
		return cmdServe(rest)
	default:
		fmt.Fprintf(os.Stderr, "未知命令: %s\n\n", cmd)
		usage(os.Stderr)
		return fmt.Errorf("未知命令 %q", cmd)
	}
}

func usage(w *os.File) {
	fmt.Fprintf(w, `wb —— 本地称量批次记录工具 (Go, 仅标准库)

用法:
  wb init [--data D]                         初始化/恢复数据目录
  wb batch create <编号> [--name N] [--unit U] [--data D]
  wb batch list [--data D] [--json]
  wb batch show <编号> [--data D] [--json]
  wb reading add --batch B --sample S --value V [--unit U] [--operator O] [--note T] [--taken-at RFC3339] [--data D]
  wb retest --batch B --sample S --value V [--unit U] [--operator O] [--note T] [--data D]   返工期复测
  wb readings <批次> [--limit 200] [--offset 0] [--json] [--data D]   称量归属台账/预览
  wb preview <批次> [--limit 200] [--offset 0] [--json] [--data D]      固定窗口批次预览
  wb seal <批次> [--key K] [--json] [--data D]        封存当前轮次(重试幂等, 不递增版号)
  wb rework <批次> [--from N] [--cycle RW-1] [--reason T] [--data D] 基于已封存版返工
  wb versions <批次> [--json] [--data D]               列出全部封存版号
  wb export <批次> --version N|latest [--format json|csv|ledger|bundle] [--out PATH] [--data D]
  wb export-verify --file PATH.json                    校验单文件导出的版号一致性与摘要
  wb verify [--json] [--data D]                        崩溃恢复 + WAL/清单完整性检查
  wb demo [--data D]                                   跑完整业务与并发一致性演示
  wb bench-preview [--total 1000000] [--unrelated 10,100,1000,10000] [--out F] [--md F]
  wb serve [--addr :8080] [--data D]                   启动本地 HTTP 看板
  wb crash-run --data D --point <屏障点>               测试用: 脚本化崩溃(集成测试调用)
  wb soak --data D --batch B --count N [--interval 1ms] 测试用: 持续写入供 SIGKILL 测试

全局: 所有命令可用 --data 指定数据目录(默认 ./weighdata); 环境变量 WB_DATA 可设置默认值。
`)
}

// commonFlags 注册所有命令共用的 --data / --json。
func commonFlags(fs *flag.FlagSet) (dataDir *string, asJSON *bool) {
	def := os.Getenv("WB_DATA")
	if def == "" {
		def = "./weighdata"
	}
	dataDir = fs.String("data", def, "数据目录")
	asJSON = fs.Bool("json", false, "以 JSON 输出")
	return
}

func newFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	return fs
}

func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func newTable() *tabwriter.Writer {
	return tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
}
