// Config.hpp —— 键值配置解析（支持命令行 key=value 覆盖与 include 注释）
#pragma once

#include <map>
#include <string>
#include <fstream>
#include <sstream>
#include <stdexcept>

namespace adv2d {

class Config {
public:
    void load_file(const std::string &path) {
        std::ifstream in(path);
        if (!in) throw std::runtime_error("无法打开配置文件: " + path);
        std::string line;
        while (std::getline(in, line)) {
            // 去掉行首空格与注释（# 或 //）
            auto pos = line.find('#');
            if (pos != std::string::npos) line.erase(pos);
            pos = line.find("//");
            if (pos != std::string::npos) line.erase(pos);
            auto eq = line.find('=');
            if (eq == std::string::npos) continue;
            std::string k = trim(line.substr(0, eq));
            std::string v = trim(line.substr(eq + 1));
            if (!k.empty()) data_[k] = v;
        }
    }

    // 命令行参数形式：key=value（直接覆盖文件配置）；argv 中从下标 begin 开始
    void apply_args(int argc, char **argv, int begin = 1) {
        for (int i = begin; i < argc; ++i) {
            std::string a = argv[i];
            auto eq = a.find('=');
            if (eq == std::string::npos)
                throw std::runtime_error("参数必须为 key=value 形式: " + a);
            data_[trim(a.substr(0, eq))] = trim(a.substr(eq + 1));
        }
    }

    std::string get(const std::string &key) const {
        auto it = data_.find(key);
        if (it == data_.end())
            throw std::runtime_error("缺少必需配置项: " + key);
        return it->second;
    }

    std::string get(const std::string &key, const std::string &def) const {
        auto it = data_.find(key);
        return it == data_.end() ? def : it->second;
    }

    double get_double(const std::string &key) const {
        return std::stod(get(key));
    }
    double get_double(const std::string &key, double def) const {
        auto it = data_.find(key);
        return it == data_.end() ? def : std::stod(it->second);
    }
    int get_int(const std::string &key) const {
        return std::stoi(get(key));
    }
    int get_int(const std::string &key, int def) const {
        auto it = data_.find(key);
        return it == data_.end() ? def : std::stoi(it->second);
    }

private:
    std::map<std::string, std::string> data_;

    static std::string trim(const std::string &s) {
        size_t a = s.find_first_not_of(" \t\r\n");
        if (a == std::string::npos) return "";
        size_t b = s.find_last_not_of(" \t\r\n");
        return s.substr(a, b - a + 1);
    }
};

}  // namespace adv2d
