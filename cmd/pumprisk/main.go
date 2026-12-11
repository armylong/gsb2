// Command pumprisk 是冷却泵掉压风险的本机批推断工具。
//
// 子命令：
//
//	single   推断单条开机记录（JSON 对象），输出一条 Result
//	batch    流式推断批量记录（JSONL 或 JSON 数组），按原始顺序交付
//	segment  计算一个记录片段，可携带/返回 GRU 状态检查点（跨批次续算）
//	chaos    在分段执行中注入“段失败 + 迟到旧结果”，验证幂等去重与续算
//	selftest 用内置固定场景做属性自检
//	version  打印版本
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

var version = "1.0.0"

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

// run 拆分命令并把输入输出流显式传入，便于在 Go 测试中直接驱动 CLI。
func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		printUsage(stderr)
		return 2
	}
	cmd, rest := args[0], args[1:]
	var err error
	switch cmd {
	case "single":
		err = runSingle(rest, stdin, stdout, stderr)
	case "batch":
		err = runBatch(rest, stdin, stdout, stderr, false)
	case "segment":
		err = runSegment(rest, stdin, stdout, stderr)
	case "chaos":
		err = runBatch(rest, stdin, stdout, stderr, true)
	case "selftest":
		err = runSelftest(rest, stdout, stderr)
	case "version", "-v", "--version":
		fmt.Fprintf(stdout, "pumprisk %s\n", version)
		return 0
	case "help", "-h", "--help":
		printUsage(stdout)
		return 0
	default:
		fmt.Fprintf(stderr, "未知子命令: %s\n\n", cmd)
		printUsage(stderr)
		return 2
	}
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		fmt.Fprintf(stderr, "pumprisk: 错误: %v\n", err)
		return 1
	}
	return 0
}

func printUsage(w io.Writer) {
	fmt.Fprint(w, `pumprisk - 冷却泵掉压序列批推断工具

用法:
  pumprisk single  --input <record.json> [--params config/model_params.json] [--output -|file]
  pumprisk batch   --input <batch.jsonl|batch.json|-> [--params ...] [--output -|file]
                   [--concurrency 8] [--segment-samples 4096] [--window-samples 262144]
                   [--format jsonl|json] [--stats-file report.json]
  pumprisk segment --input <segment.json|-> [--params ...] [--output -|file]
  pumprisk chaos   --input <batch.jsonl> [--fail-record R-ID] [--fail-segment 0]
                   [--report report.json] [batch 的其余参数]
  pumprisk selftest [--params ...]
  pumprisk version

说明:
  单条与批量入口读取同一份模型参数；所有模式的逐采样概率口径一致，
  Go 侧任意模式之间概率绝对差为 0（同一运算顺序），跨实现核对容差 1e-9。
`)
}

// defaultParamsPath 返回默认参数路径：优先环境变量；其次当前工作目录下的
// config/model_params.json（在仓库根运行的标准方式）；再按仓库构建布局
// 相对可执行文件回退（二进制位于 <root>/tmp/pumprisk 时找 <root>/config）。
func defaultParamsPath() string {
	const rel = "config/model_params.json"
	if p := os.Getenv("PUMPRISK_PARAMS"); p != "" {
		return p
	}
	if _, err := os.Stat(rel); err == nil {
		return rel
	}
	if exe, err := os.Executable(); err == nil {
		candidate := filepath.Clean(filepath.Join(filepath.Dir(exe), "..", "config", "model_params.json"))
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return rel
}
