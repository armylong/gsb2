// 测试公共工具：临时目录、进程拉起/杀死、文件读写。
#pragma once

#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <string>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <fcntl.h>
#include <unistd.h>
#include <vector>

#include "lathebatch/lathebatch.h"
#include "test_framework.h"

namespace lbtest {

inline lathebatch::MeasurementVersion make_test_version(const std::string& vid,
                                                        const std::string& part,
                                                        const std::string& source,
                                                        double outer_diameter) {
  lathebatch::MeasurementVersion v;
  v.version_id = vid;
  v.part_id = part;
  v.source = source;
  v.group_id = "G1";
  v.captured_at_ms = 1733500000000LL;
  v.dims = {
      {"outer_diameter", outer_diameter, 25.0, 0.020, -0.010},
      {"length", 120.0, 120.0, 0.050, -0.050},
      {"bore", 12.004, 12.0, 0.015, 0.0},
  };
  return v;
}

inline std::string temp_dir(const std::string& prefix) {
  std::string base = "/tmp/lathebatch_test_";
  base += prefix + "_" + std::to_string(getpid()) + "_" +
          std::to_string(long(rand()) ^ long(time(nullptr)));
  mkdir(base.c_str(), 0755);
  return base;
}

inline void remove_tree(const std::string& path) {
  // 测试目录里都是本程序生成的小文件；用系统 rm -rf 清理。
  std::string cmd = "rm -rf -- '" + path + "'";
  int rc = std::system(cmd.c_str());
  (void)rc;
}

inline bool file_exists(const std::string& p) {
  struct stat st {};
  return ::stat(p.c_str(), &st) == 0;
}

inline void write_file(const std::string& path, const std::string& content) {
  FILE* f = std::fopen(path.c_str(), "wb");
  if (!f) throw std::runtime_error("cannot write " + path);
  std::fwrite(content.data(), 1, content.size(), f);
  std::fclose(f);
}

inline std::string read_file(const std::string& path) {
  FILE* f = std::fopen(path.c_str(), "rb");
  if (!f) throw std::runtime_error("cannot read " + path);
  std::string out;
  char buf[4096];
  size_t n;
  while ((n = std::fread(buf, 1, sizeof(buf), f)) > 0) out.append(buf, n);
  std::fclose(f);
  return out;
}

// 拉起子进程（可执行文件 + 参数），返回 pid；子进程 stdout/stderr 重定向到日志文件。
inline pid_t spawn_process(const std::string& exe, const std::vector<std::string>& args,
                           const std::string& log_path) {
  pid_t pid = fork();
  if (pid < 0) throw std::runtime_error("fork failed");
  if (pid == 0) {
    int logfd = ::open(log_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (logfd >= 0) {
      ::dup2(logfd, STDOUT_FILENO);
      ::dup2(logfd, STDERR_FILENO);
      if (logfd > 2) ::close(logfd);
    }
    std::vector<char*> argv;
    argv.push_back(const_cast<char*>(exe.c_str()));
    for (const auto& a : args) argv.push_back(const_cast<char*>(a.c_str()));
    argv.push_back(nullptr);
    execv(exe.c_str(), argv.data());
    _exit(127);
  }
  return pid;
}

inline int wait_exit(pid_t pid) {
  int status = 0;
  waitpid(pid, &status, 0);
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return -1;
}

}  // namespace lbtest
