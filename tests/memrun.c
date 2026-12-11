/*
 * memrun.c — 子进程内存闸门：fork/exec 运行命令，用 wait4 的 rusage
 * 取子进程峰值常驻内存，超过 --limit-mb 即失败。
 *
 * 用法: memrun <limit_mb> -- <command> [args...]
 * 退出码: 子进程退出码原样透传；超过内存上限返回 100；用法错误返回 2。
 * macOS 的 ru_maxrss 单位为字节，Linux 为 KiB，这里按数量级自动归一。
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <sys/wait.h>
#include <sys/resource.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 4 || strcmp(argv[2], "--") != 0) {
        fprintf(stderr, "用法: memrun <limit_mb> -- <cmd> [args...]\n");
        return 2;
    }
    long limit_mb = strtol(argv[1], NULL, 10);
    if (limit_mb <= 0) { fprintf(stderr, "memrun: 非法内存上限\n"); return 2; }

    pid_t pid = fork();
    if (pid < 0) { perror("fork"); return 2; }
    if (pid == 0) {
        execvp(argv[3], argv + 3);
        fprintf(stderr, "memrun: exec %s 失败: %s\n", argv[3], strerror(errno));
        _exit(127);
    }

    int status = 0;
    struct rusage ru;
    if (wait4(pid, &status, 0, &ru) < 0) { perror("wait4"); return 2; }

    long long maxrss_raw = (long long)ru.ru_maxrss;
    /* Darwin: 字节; Linux: KiB。大于 1_000_000 基本可判定为字节单位 */
    long long maxrss_kb = (maxrss_raw > 1000000) ? maxrss_raw / 1024 : maxrss_raw;
    printf("MEMRUN_MAXRSS_KB=%lld LIMIT_MB=%ld\n", maxrss_kb, limit_mb);
    fflush(stdout);

    if (maxrss_kb > limit_mb * 1024LL) {
        fprintf(stderr, "memrun: 峰值内存 %lld KiB 超过上限 %ld MiB\n",
                maxrss_kb, limit_mb);
        return 100;
    }
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
    return 1;
}
