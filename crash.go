package milllog

import (
	"os"
)

// SetCrashHooks 安装测试用崩溃注入钩子。
//
// batchHook 在一批数据写完文件、fsync 之前触发；groupHook 在班组
// 确认事件写完、fsync 之前触发。钩子通常调用 os.Exit 模拟进程被
// SIGKILL，从而在磁盘上留下半批/半事件的撕裂尾部，验证恢复逻辑。
// 传 nil 清除钩子。
func (l *Log) SetCrashHooks(batchHook, groupHook func()) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.crashHookBatch = batchHook
	l.crashHookGroup = groupHook
}

// crashExit 是子进程崩溃测试统一使用的退出码。
const crashExit = 77

// maybeCrash 根据环境变量决定是否在写入中途"被杀"。
// 由 TestProcessCrashRecovery 派生子进程时注入。
func maybeCrash(stage string) {
	if os.Getenv("MILLLOG_CRASH_STAGE") == stage {
		os.Exit(crashExit)
	}
}
