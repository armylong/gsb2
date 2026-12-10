#include <cstdio>

#include "test_framework.h"

int main() {
    int passed = 0;
    for (auto& c : tst::registry()) {
        int before = tst::failures();
        std::printf("[ RUN  ] %s\n", c.name.c_str());
        c.fn();
        if (tst::failures() == before) {
            std::printf("[ PASS ] %s\n", c.name.c_str());
            ++passed;
        } else {
            std::printf("[ FAIL ] %s\n", c.name.c_str());
        }
    }
    std::printf("\n%d/%d cases passed, %d assertion failures\n", passed,
                int(tst::registry().size()), tst::failures());
    return tst::failures() == 0 ? 0 : 1;
}
