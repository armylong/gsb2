// Configuration parsing and validation tests.
#include <cmath>
#include <cstdio>
#include <string>

#include "filtersand/config.hpp"
#include "filtersand/json.hpp"
#include "test_util.hpp"

namespace {

using test::Checker;

fs::Json minimalLayer() {
    return fs::Json::parse(R"({
      "length": 1.0, "cells": 10, "porosity": 0.4,
      "fast": {"type": "linear", "kd": 1e-5}
    })");
}

std::string wrap(const std::string& layers, const std::string& extra = "") {
    return R"({"end_time": 1.0, "layers": [)" + layers +
           R"(], "schedule": [{"time": 0, "flow": 1.0, "inlet_concentration": 1.0}])" + extra + "}";
}

void expectReject(Checker& c, const std::string& text, const std::string& what) {
    bool threw = false;
    try {
        fs::parseConfig(fs::Json::parse(text));
    } catch (const std::exception&) {
        threw = true;
    }
    c.ok(threw, what);
}

}  // namespace

int main() {
    Checker c;
    c.context = "config";

    // Valid minimal configuration with defaults.
    const fs::Config cfg = fs::parseConfig(fs::Json::parse(wrap(
        R"({"length": 1.0, "cells": 25, "porosity": 0.4, "bulk_density": 1500,
             "fast": {"type": "langmuir", "qmax": 0.01, "b": 3.0},
             "slow": {"type": "linear", "kd": 2e-5}, "slow_rate": 0.01})")));
    c.ok(cfg.layers.size() == 1, "one layer parsed");
    c.ok(cfg.layers[0].cells == 25, "cell count parsed");
    c.ok(cfg.spatial_order == 2, "default second-order reconstruction");
    c.ok(cfg.adaptive_time, "adaptive time stepping by default");
    c.near(cfg.layers[0].fast.value(1.0), 0.01 * 3.0 / 4.0, 1e-12, "Langmuir value");
    c.near(cfg.layers[0].fast.derivative(1.0), 0.01 * 3.0 / 16.0, 1e-12, "Langmuir derivative");

    // Isotherm monotonicity and non-negativity.
    fs::Isotherm iso;
    iso.type = fs::IsothermType::Langmuir;
    iso.qmax = 0.02;
    iso.b = 50.0;
    double previous = 0.0;
    for (double conc : {0.0, 1e-6, 1e-3, 0.1, 1.0, 10.0}) {
        const double v = iso.value(conc);
        c.greaterEqual(v, previous, "Langmuir is monotone");
        c.greaterEqual(v, 0.0, "Langmuir is non-negative");
        c.greaterEqual(iso.derivative(conc), 0.0, "Langmuir derivative non-negative");
        previous = v;
    }

    c.context = "config-reject";
    expectReject(c, wrap(R"({"length": -1.0, "cells": 10, "porosity": 0.4})"), "negative length");
    expectReject(c, wrap(R"({"length": 1.0, "cells": 0, "porosity": 0.4})"), "zero cells");
    expectReject(c, wrap(R"({"length": 1.0, "cells": 10, "porosity": 0.0})"), "zero porosity");
    expectReject(c, wrap(R"({"length": 1.0, "cells": 10, "porosity": 1.5})"), "porosity above one");
    expectReject(c, wrap(R"({"length": 1.0, "cells": 10, "porosity": 0.4, "bulk_density": -1})"),
                 "negative bulk density");
    expectReject(c, wrap(R"({"length": 1.0, "cells": 10, "porosity": 0.4, "slow_rate": -0.1})"),
                 "negative slow rate");
    expectReject(c, wrap(R"({"length": 1.0, "cells": 10, "porosity": 0.4,
                             "fast": {"type": "linear", "kd": -2}})" ),
                 "negative kd");
    expectReject(c, wrap(R"({"length": 1.0, "cells": 10, "porosity": 0.4,
                             "fast": {"type": "godunov"}})" ),
                 "unknown isotherm");
    expectReject(c, R"({"end_time": 1.0, "layers": [], "schedule": [{"time": 0, "flow": 1, "inlet_concentration": 1}]})",
                 "empty layer list");
    expectReject(c, R"({"end_time": 1.0, "layers": [{"length":1,"cells":10,"porosity":0.4}],
                        "schedule": [{"time": 1.0, "flow": 1, "inlet_concentration": 1}]})",
                 "schedule must start at zero");
    expectReject(c, R"({"end_time": 1.0, "layers": [{"length":1,"cells":10,"porosity":0.4}],
                        "schedule": [{"time": 0, "flow": -1, "inlet_concentration": 1}]})",
                 "negative flow");
    expectReject(c, R"({"end_time": 0.0, "layers": [{"length":1,"cells":10,"porosity":0.4}],
                        "schedule": [{"time": 0, "flow": 1, "inlet_concentration": 1}]})",
                 "non-positive end time");
    expectReject(c, R"({"end_time": 1.0, "layers": [{"length":1,"cells":10,"porosity":0.4}],
                        "schedule": [{"time":0,"flow":1,"inlet_concentration":1},
                                     {"time":0,"flow":2,"inlet_concentration":1}]})",
                 "non-increasing schedule times");

    // Malformed JSON reports a position.
    bool json_error = false;
    try {
        fs::Json::parse("{\"a\": }");
    } catch (const fs::JsonError& e) {
        json_error = true;
        c.ok(std::string(e.what()).find("byte") != std::string::npos, "JSON error carries a byte offset");
    }
    c.ok(json_error, "malformed JSON is rejected");
    for (const std::string& bad : {"[1,2,]", "{\"a\":1,}", "01", "{\"a\":1} trailing", "\"\\uD800\""}) {
        bool threw = false;
        try {
            fs::Json::parse(bad);
        } catch (const fs::JsonError&) {
            threw = true;
        }
        c.ok(threw, "rejects malformed JSON: " + bad);
    }
    // Valid JSON primitives and escapes.
    const fs::Json j = fs::Json::parse(R"({"s": "a\u00e9\n", "n": -1.5e3, "b": true, "z": null})");
    c.ok(j["s"].asString() == "a\xc3\xa9\n", "unicode escape decoded");
    c.near(j["n"].asNumber(), -1500.0, 1e-15, "number parsed");
    c.ok(j["b"].asBool(), "boolean parsed");
    c.ok(j["z"].isNull(), "null parsed");

    return c.report("config_tests");
}
