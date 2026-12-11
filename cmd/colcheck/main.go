// colcheck 是本地纺织配色复核命令行工具，不依赖任何外部服务。
//
// 用法：
//
//	colcheck [选项] [清单文件]   清单文件省略或为 - 时从标准输入读取
//
// 选项：
//
//	-chunk N      底层读取块大小（字节），默认 4096；调小可验证任意字节断点一致性
//	-summary      只输出每卷汇总与织行数，不逐条输出色段
//	-spool-dir D  超大卷的磁盘假脱机目录，默认系统临时目录
//	-memstats     运行结束后在 stderr 打印运行时内存统计
package main

import (
	"flag"
	"fmt"
	"os"
	"runtime"

	"colcheck/internal/app"
)

func main() {
	chunk := flag.Int("chunk", 4096, "底层读取块大小（字节）")
	summary := flag.Bool("summary", false, "只输出每卷汇总，不逐条输出织行")
	spoolDir := flag.String("spool-dir", "", "磁盘假脱机目录（默认系统临时目录）")
	memstats := flag.Bool("memstats", false, "结束后在 stderr 打印内存统计")
	flag.Usage = func() {
		fmt.Fprintf(os.Stderr, "用法: %s [选项] [清单文件|-]\n", os.Args[0])
		flag.PrintDefaults()
	}
	flag.Parse()

	path := ""
	if flag.NArg() > 0 {
		path = flag.Arg(0)
	}
	var ms1, ms2 runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&ms1)

	st, err := app.RunFile(path, app.Config{
		Output:      os.Stdout,
		Diag:        os.Stderr,
		ChunkSize:   *chunk,
		SpoolDir:    *spoolDir,
		SummaryOnly: *summary,
	})

	runtime.ReadMemStats(&ms2)
	if *memstats {
		fmt.Fprintf(os.Stderr,
			"内存统计: 堆峰值=%dKiB 系统取得=%dKiB 堆分配累计=%dKiB 栈在用=%dKiB\n",
			ms2.HeapAlloc/1024, ms2.Sys/1024, ms2.TotalAlloc/1024, ms2.StackInuse/1024)
		fmt.Fprintf(os.Stderr,
			"汇总: 卷=%d 完成=%d 未完成=%d 错误=%d 织行总数=%d 最大卷=卷%d\n",
			st.Rolls, st.Completed, st.Unfinished, st.Failed, st.TotalRows, st.MaxRowsRoll)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "运行失败: %v\n", err)
		os.Exit(2)
	}
	if st.Unfinished > 0 || st.Failed > 0 || st.DiagCount > 0 {
		os.Exit(1)
	}
}
