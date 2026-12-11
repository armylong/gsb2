#include "input.h"
#include "solver.h"
#include "output.h"
#include "verify.h"

#include <chrono>
#include <exception>
#include <iostream>

using namespace heat1d;

static int do_run(const std::string& path,
                  const std::string& snap_out,
                  const std::string& energy_out) {
    Case c = parse_input(path);
    std::cout << "case: " << c.title << '\n';
    std::cout << "layers: " << c.layers.size()
              << ", total thickness: " << c.total_thickness() << " m\n";

    Solver s(c);
    auto t0 = std::chrono::steady_clock::now();
    s.run();
    auto t1 = std::chrono::steady_clock::now();
    double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();

    print_summary(s);
    std::cout << "wall time: " << ms << " ms\n";

    if (!snap_out.empty())    write_snapshot(s, snap_out);
    if (!energy_out.empty())  write_energy_log(s, energy_out);
    if (!c.snapshot_path.empty()) write_snapshot(s, c.snapshot_path);
    if (!c.energy_path.empty())   write_energy_log(s, c.energy_path);
    return 0;
}

int main(int argc, char** argv) {
    if (argc < 2) {
        std::cout <<
            "usage:\n"
            "  heat1d run <input.txt> [snapshot.csv] [energy.csv]\n"
            "  heat1d verify [out_dir]            内置解析解验证套件\n"
            "  heat1d thin <input.txt> [out_dir]  固定本地输入薄层核对\n";
        return 1;
    }
    try {
        std::string cmd = argv[1];
        if (cmd == "run" && argc >= 3) {
            std::string snap, en;
            if (argc >= 4) snap = argv[3];
            if (argc >= 5) en   = argv[4];
            return do_run(argv[2], snap, en);
        }
        if (cmd == "verify") {
            // argv: [0]=prog [1]=verify [2]=out_dir(可选)
            std::string out = (argc >= 3) ? std::string(argv[2]) : std::string();
            auto rep = run_verification(out);
            std::cout << rep.text;
            return rep.all_pass ? 0 : 2;
        }
        if (cmd == "thin" && argc >= 3) {
            // argv: [0]=prog [1]=thin [2]=input [3]=out_dir(可选)
            std::string out = (argc >= 4) ? std::string(argv[3]) : std::string();
            auto rep = run_thin_input_check(argv[2], out);
            std::cout << rep.text;
            return rep.all_pass ? 0 : 2;
        }
        std::cerr << "unknown command or missing arguments\n";
        return 1;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << '\n';
        return 1;
    }
}
