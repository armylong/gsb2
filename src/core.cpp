// sensor_window._core —— 海量多维传感器滑动窗口统计 / 连续越限告警的 C++17 内核。
//
// 设计目标:
//   1. 与 sensor_window.reference.ReferenceWindowEngine 的计算口径逐操作对齐
//      (相同的事件顺序、相同的加减顺序、相同的分位数线性插值公式);
//   2. 热路径无 Python 级循环: 事件解析 / 分组 intern / 窗口淘汰 / 告警状态机
//      全部在原生层完成, 仅在取回结果时构造一次 Python 对象;
//   3. 窗口内只保存原始 double (ts, value), 不保留任何 Python 对象;
//   4. 全部资源 RAII 管理, 异常输入抛 Python 异常而不是崩溃。
//
// 注意: 编译时必须关闭浮点收缩 (-ffp-contract=off 且不得使用 -ffast-math),
// 否则分位数 / 方差表达式可能被编译成单轮舍入的 FMA, 与 Python 双轮舍入差 1 ULP。

#include <Python.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <deque>
#include <string>
#include <unordered_map>
#include <vector>

#ifndef CORE_MODULE_NAME
#define CORE_MODULE_NAME _core
#endif

#define SW_STR2(x) #x
#define SW_STR(x) SW_STR2(x)
#define SW_PASTE2(a, b) a##b
#define SW_PASTE(a, b) SW_PASTE2(a, b)

namespace sw {

// ---------------------------------------------------------------------------
// 数据结构
// ---------------------------------------------------------------------------

struct Entry {
    double ts;
    double v;
};

struct Limit {
    bool has_low = false;
    bool has_high = false;
    double low = 0.0;
    double high = 0.0;
};

struct AlertRec {
    long long index;       // 全局(跨批次)事件下标, 从 0 开始
    std::vector<std::string> keys;
    double ts;
    double value;
    int side;              // +1 = high, -1 = low
    double threshold;
    int streak;            // 触发时的连续越限计数 (恒等于 consecutive)
};

struct Group {
    std::vector<std::string> keys;
    PyObject* key_py = nullptr;        // 拥有的 Python 键对象引用(用于哈希快路径/比对)
    std::deque<Entry> win;          // 按到达顺序保存窗口内事件
    double wm = -INFINITY;          // 本组已见最大时间戳(水位)
    long long total_seen = 0;       // 本组累计事件数(含已淘汰)
    long long n = 0;                // 当前窗口条目数
    double sum = 0.0;               // 维护式求和(插入加 / 淘汰减, 顺序与参考实现一致)
    double sumsq = 0.0;             // 维护式平方和
    int streak = 0;                 // 连续越限计数
    Limit lim;
};

struct KeyHash {
    size_t operator()(const std::vector<std::string>& k) const noexcept {
        // FNV-1a over raw bytes, 再混入分隔符, 避免 ["a","b"] 与 ["ab"] 碰撞。
        size_t h = static_cast<size_t>(1469598103934665603ULL);
        for (const std::string& s : k) {
            for (unsigned char c : s) {
                h ^= static_cast<size_t>(c);
                h *= static_cast<size_t>(1099511628211ULL);
            }
            h ^= static_cast<size_t>(0x9e3779b97f4a7c15ULL);
        }
        return h;
    }
};

struct KeyEq {
    bool operator()(const std::vector<std::string>& a,
                    const std::vector<std::string>& b) const noexcept {
        if (a.size() != b.size()) return false;
        for (size_t i = 0; i < a.size(); ++i) {
            if (a[i] != b[i]) return false;
        }
        return true;
    }
};

struct EngineState {
    double window_sec = 60.0;
    std::vector<double> quantiles;
    bool g_has_low = false;
    bool g_has_high = false;
    double g_low = 0.0;
    double g_high = 0.0;
    int consecutive = 3;

    // 分组键 -> gid (行式事件路径的字符串值回退表)
    std::unordered_map<std::vector<std::string>, int, KeyHash, KeyEq> gid_of;
    // Python 键哈希 -> 候选 gid 桶(热路径主表, 利用 Python 缓存的元组/字符串哈希)
    std::unordered_map<uint64_t, std::vector<int>> gid_by_hash;
    // 按 gid(首次出现顺序) 排列的分组状态
    std::vector<Group> groups;
    // 显式配置的分组阈值覆盖
    std::unordered_map<std::vector<std::string>, Limit, KeyHash, KeyEq> limits;
    // 告警明细(按触发顺序)
    std::vector<AlertRec> alerts;
    long long event_count = 0;

    ~EngineState() {
        // 调用发生在持有 GIL 的解释器拆除/类型释放路径上。
        for (Group& g : groups) {
            Py_XDECREF(g.key_py);
            g.key_py = nullptr;
        }
    }
};

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

static bool parse_optional_double(PyObject* obj, bool* has, double* out) {
    if (obj == nullptr || obj == Py_None) {
        *has = false;
        return true;
    }
    double d = PyFloat_AsDouble(obj);
    if (PyErr_Occurred()) return false;
    if (!std::isfinite(d)) {
        PyErr_SetString(PyExc_ValueError, "threshold must be a finite number or None");
        return false;
    }
    *has = true;
    *out = d;
    return true;
}

// 把 Python 的分组键(字符串元组/列表, 或单个字符串)抽取为 vector<string>。
static bool extract_keys(PyObject* keyobj, std::vector<std::string>& out) {
    out.clear();
    if (PyUnicode_Check(keyobj)) {
        Py_ssize_t size = 0;
        const char* p = PyUnicode_AsUTF8AndSize(keyobj, &size);
        if (p == nullptr) return false;
        out.emplace_back(p, static_cast<size_t>(size));
        return true;
    }
    PyObject* seq = PySequence_Fast(keyobj, "group keys must be a tuple/list of strings");
    if (seq == nullptr) return false;
    Py_ssize_t m = PySequence_Fast_GET_SIZE(seq);
    for (Py_ssize_t i = 0; i < m; ++i) {
        PyObject* s = PySequence_Fast_GET_ITEM(seq, i);
        if (!PyUnicode_Check(s)) {
            Py_DECREF(seq);
            PyErr_SetString(PyExc_TypeError, "each group key must be a str");
            return false;
        }
        Py_ssize_t size = 0;
        const char* p = PyUnicode_AsUTF8AndSize(s, &size);
        if (p == nullptr) {
            Py_DECREF(seq);
            return false;
        }
        out.emplace_back(p, static_cast<size_t>(size));
    }
    Py_DECREF(seq);
    if (out.empty()) {
        PyErr_SetString(PyExc_ValueError, "group key tuple must contain at least one key");
        return false;
    }
    return true;
}

static void apply_default_limit(Group& g, EngineState* st) {
    g.lim = st->g_has_low || st->g_has_high
                ? Limit{st->g_has_low, st->g_has_high, st->g_low, st->g_high}
                : Limit{};
    auto lit = st->limits.find(g.keys);
    if (lit != st->limits.end()) g.lim = lit->second;
}

static int intern_group(EngineState* st, const std::vector<std::string>& k) {
    auto it = st->gid_of.find(k);
    if (it != st->gid_of.end()) return it->second;
    int gid = static_cast<int>(st->groups.size());
    Group g;
    g.keys = k;
    apply_default_limit(g, st);
    st->gid_of.emplace(k, gid);
    st->groups.push_back(std::move(g));
    return gid;
}

// 热路径分组 intern: 优先用 Python 键对象的缓存哈希 + 指针/等值比对,
// 每个事件不做任何字符串拷贝; 仅在分组首次出现时抽取一次键字符串。
// 返回 gid; 失败返回 -1 且已设置 Python 异常。
static int intern_py_key(EngineState* st, PyObject* keyobj) {
    Py_hash_t h = PyObject_Hash(keyobj);
    if (h != -1) {
        uint64_t uh = static_cast<uint64_t>(h);
        auto itb = st->gid_by_hash.find(uh);
        if (itb != st->gid_by_hash.end()) {
            for (int gid : itb->second) {
                Group& g = st->groups[static_cast<size_t>(gid)];
                int eq;
                if (g.key_py == keyobj) {
                    eq = 1;
                } else {
                    eq = PyObject_RichCompareBool(keyobj, g.key_py, Py_EQ);
                    if (eq < 0) return -1;
                }
                if (eq) return gid;
            }
        }
        Group g;
        if (!extract_keys(keyobj, g.keys)) return -1;
        g.key_py = keyobj;
        Py_INCREF(keyobj);
        apply_default_limit(g, st);
        int gid = static_cast<int>(st->groups.size());
        st->groups.push_back(std::move(g));
        st->gid_by_hash[uh].push_back(gid);
        return gid;
    }
    // 不可哈希键(例如 list): 清除 TypeError, 退回字符串值表路径。
    PyErr_Clear();
    std::vector<std::string> k;
    if (!extract_keys(keyobj, k)) return -1;
    return intern_group(st, k);
}

static void clear_groups(EngineState* st) {
    for (Group& g : st->groups) Py_XDECREF(g.key_py);
    st->gid_of.clear();
    st->gid_by_hash.clear();
    st->groups.clear();
}

// 与 sensor_window.reference._quantile_sorted 完全相同的 type-7 线性插值。
static double quantile_linear(const std::vector<double>& sorted_vals, double q) {
    const size_t n = sorted_vals.size();
    if (n == 1) return sorted_vals[0];
    double h = q * static_cast<double>(n - 1);
    double lo_d = std::floor(h);
    double frac = h - lo_d;
    size_t lo = static_cast<size_t>(lo_d);
    if (lo + 1 >= n) return sorted_vals[n - 1];
    double x0 = sorted_vals[lo];
    double x1 = sorted_vals[lo + 1];
    return x0 + frac * (x1 - x0);
}

// 单事件状态推进。运算顺序必须与 ReferenceWindowEngine._handle 逐行对应。
static void handle_event(EngineState* st, int gid, long long global_index,
                         double ts, double v) {
    Group& g = st->groups[static_cast<size_t>(gid)];
    ++g.total_seen;
    if (!std::isfinite(g.wm)) {
        g.wm = ts;
    } else if (ts > g.wm) {
        g.wm = ts;
    }
    double cut = g.wm - st->window_sec;
    while (!g.win.empty() && g.win.front().ts < cut) {
        Entry old = g.win.front();
        g.win.pop_front();
        --g.n;
        g.sum -= old.v;
        g.sumsq -= old.v * old.v;  // -ffp-contract=off: 乘法与减法各自舍入
    }
    g.win.push_back(Entry{ts, v});
    ++g.n;
    g.sum += v;
    g.sumsq += v * v;

    bool breach = false;
    int side = 0;
    double threshold = 0.0;
    if (g.lim.has_high && v > g.lim.high) {
        breach = true;
        side = 1;
        threshold = g.lim.high;
    } else if (g.lim.has_low && v < g.lim.low) {
        breach = true;
        side = -1;
        threshold = g.lim.low;
    }
    if (breach) {
        ++g.streak;
        if (g.streak == st->consecutive) {
            AlertRec rec;
            rec.index = global_index;
            rec.keys = g.keys;
            rec.ts = ts;
            rec.value = v;
            rec.side = side;
            rec.threshold = threshold;
            rec.streak = g.streak;
            st->alerts.push_back(std::move(rec));
        }
    } else {
        g.streak = 0;
    }
}

// ---------------------------------------------------------------------------
// Python 类型 CoreEngine
// ---------------------------------------------------------------------------

typedef struct {
    PyObject_HEAD EngineState* st;
} CoreEngineObject;

static void engine_dealloc(CoreEngineObject* self) {
    delete self->st;
    self->st = nullptr;
    Py_TYPE(self)->tp_free(reinterpret_cast<PyObject*>(self));
}

static int engine_init(CoreEngineObject* self, PyObject* args, PyObject* kwds) {
    static const char* kwlist[] = {"window_sec", "quantiles", "low", "high",
                                   "consecutive", "limits", nullptr};
    double window_sec = 60.0;
    PyObject* qobj = nullptr;
    PyObject* lowobj = nullptr;
    PyObject* highobj = nullptr;
    int consecutive = 3;
    PyObject* limitsobj = nullptr;
    if (!PyArg_ParseTupleAndKeywords(args, kwds, "d|OOOiO",
                                     const_cast<char**>(kwlist),
                                     &window_sec, &qobj, &lowobj, &highobj,
                                     &consecutive, &limitsobj)) {
        return -1;
    }
    if (!std::isfinite(window_sec) || window_sec <= 0.0) {
        PyErr_SetString(PyExc_ValueError, "window_sec must be a finite positive number");
        return -1;
    }
    if (consecutive < 1) {
        PyErr_SetString(PyExc_ValueError, "consecutive must be >= 1");
        return -1;
    }

    EngineState* st = new EngineState();
    st->window_sec = window_sec;
    st->consecutive = consecutive;

    bool has_low = false, has_high = false;
    double low = 0.0, high = 0.0;
    if (!parse_optional_double(lowobj, &has_low, &low) ||
        !parse_optional_double(highobj, &has_high, &high)) {
        delete st;
        return -1;
    }
    if (has_low && has_high && low >= high) {
        delete st;
        PyErr_SetString(PyExc_ValueError, "low must be strictly less than high");
        return -1;
    }
    st->g_has_low = has_low;
    st->g_has_high = has_high;
    st->g_low = low;
    st->g_high = high;

    // 分位数序列(保持配置顺序, 输出与之对齐)。
    if (qobj != nullptr && qobj != Py_None) {
        PyObject* qseq = PySequence_Fast(qobj, "quantiles must be a sequence of floats in [0,1]");
        if (qseq == nullptr) {
            delete st;
            return -1;
        }
        Py_ssize_t qn = PySequence_Fast_GET_SIZE(qseq);
        st->quantiles.reserve(static_cast<size_t>(qn));
        for (Py_ssize_t i = 0; i < qn; ++i) {
            double q = PyFloat_AsDouble(PySequence_Fast_GET_ITEM(qseq, i));
            if (PyErr_Occurred()) {
                Py_DECREF(qseq);
                delete st;
                return -1;
            }
            if (!std::isfinite(q) || q < 0.0 || q > 1.0) {
                Py_DECREF(qseq);
                delete st;
                PyErr_SetString(PyExc_ValueError, "each quantile must be in [0, 1]");
                return -1;
            }
            st->quantiles.push_back(q);
        }
        Py_DECREF(qseq);
    }

    // 可选的分组阈值覆盖: {key_tuple: (low|None, high|None)}
    if (limitsobj != nullptr && limitsobj != Py_None) {
        if (!PyDict_Check(limitsobj)) {
            delete st;
            PyErr_SetString(PyExc_TypeError, "limits must be a dict");
            return -1;
        }
        PyObject *k = nullptr, *v = nullptr;
        Py_ssize_t pos = 0;
        while (PyDict_Next(limitsobj, &pos, &k, &v)) {
            std::vector<std::string> key;
            if (!extract_keys(k, key)) {
                delete st;
                return -1;
            }
            if (!PySequence_Check(v) || PySequence_Size(v) != 2) {
                delete st;
                PyErr_SetString(PyExc_ValueError,
                                "each limits value must be a (low, high) pair");
                return -1;
            }
            PyObject* lo = PySequence_GetItem(v, 0);
            PyObject* hi = PySequence_GetItem(v, 1);
            if (lo == nullptr || hi == nullptr) {
                Py_XDECREF(lo);
                Py_XDECREF(hi);
                delete st;
                return -1;
            }
            Limit lim;
            if (!parse_optional_double(lo, &lim.has_low, &lim.low) ||
                !parse_optional_double(hi, &lim.has_high, &lim.high)) {
                Py_DECREF(lo);
                Py_DECREF(hi);
                delete st;
                return -1;
            }
            Py_DECREF(lo);
            Py_DECREF(hi);
            if (lim.has_low && lim.has_high && lim.low >= lim.high) {
                delete st;
                PyErr_SetString(PyExc_ValueError,
                                "per-group low must be strictly less than high");
                return -1;
            }
            st->limits.emplace(std::move(key), lim);
        }
    }

    self->st = st;
    return 0;
}

// 处理一条行式事件 (ts, keys, value)。失败时已设置 Python 异常并返回 false。
static bool process_row_event(EngineState* st, PyObject* ev, Py_ssize_t i) {
    // 通用序列分支下三个字段是新引用, 由守卫在函数返回时统一释放;
    // tuple/list 快路径下是借用引用, owns=false 不释放。
    struct ItemRefs {
        PyObject* p[3] = {nullptr, nullptr, nullptr};
        bool owns = false;
        ~ItemRefs() {
            if (owns) {
                for (PyObject* o : p) Py_XDECREF(o);
            }
        }
    } refs;

    if (PyTuple_Check(ev)) {
        if (PyTuple_GET_SIZE(ev) != 3) {
            PyErr_Format(PyExc_ValueError,
                         "event #%zd must be a 3-tuple (ts, keys, value)", i);
            return false;
        }
        refs.p[0] = PyTuple_GET_ITEM(ev, 0);
        refs.p[1] = PyTuple_GET_ITEM(ev, 1);
        refs.p[2] = PyTuple_GET_ITEM(ev, 2);
    } else if (PyList_Check(ev)) {
        if (PyList_GET_SIZE(ev) != 3) {
            PyErr_Format(PyExc_ValueError,
                         "event #%zd must be a 3-list (ts, keys, value)", i);
            return false;
        }
        refs.p[0] = PyList_GET_ITEM(ev, 0);
        refs.p[1] = PyList_GET_ITEM(ev, 1);
        refs.p[2] = PyList_GET_ITEM(ev, 2);
    } else {
        if (!PySequence_Check(ev)) {
            PyErr_Format(PyExc_TypeError,
                         "event #%zd must be a tuple (ts, keys, value)", i);
            return false;
        }
        if (PySequence_Size(ev) != 3) {
            PyErr_Format(PyExc_ValueError, "event #%zd must have exactly 3 fields", i);
            return false;
        }
        refs.p[0] = PySequence_GetItem(ev, 0);
        refs.p[1] = PySequence_GetItem(ev, 1);
        refs.p[2] = PySequence_GetItem(ev, 2);
        refs.owns = true;
        if (refs.p[0] == nullptr || refs.p[1] == nullptr || refs.p[2] == nullptr) {
            return false;
        }
    }

    double ts = PyFloat_AsDouble(refs.p[0]);
    double v = PyFloat_AsDouble(refs.p[2]);
    if (PyErr_Occurred()) return false;
    if (!std::isfinite(ts) || !std::isfinite(v)) {
        PyErr_Format(PyExc_ValueError,
                     "event #%zd: timestamp and value must be finite numbers", i);
        return false;
    }
    int gid = intern_py_key(st, refs.p[1]);
    if (gid < 0) return false;
    long long idx = st->event_count;
    handle_event(st, gid, idx, ts, v);
    ++st->event_count;
    return true;
}

static PyObject* engine_process(CoreEngineObject* self, PyObject* events) {
    EngineState* st = self->st;
    if (st == nullptr) {
        PyErr_SetString(PyExc_RuntimeError, "engine is not initialized");
        return nullptr;
    }
    PyObject* fast = PySequence_Fast(events,
                                     "events must be a sequence of (ts, group_keys, value)");
    if (fast == nullptr) return nullptr;
    Py_ssize_t n = PySequence_Fast_GET_SIZE(fast);
    for (Py_ssize_t i = 0; i < n; ++i) {
        PyObject* ev = PySequence_Fast_GET_ITEM(fast, i);
        if (!process_row_event(st, ev, i)) {
            Py_DECREF(fast);
            return nullptr;
        }
    }
    Py_DECREF(fast);
    Py_RETURN_NONE;
}

// 列式批量快路径的 RAII 资源守卫。
struct BufferGuard {
    Py_buffer buf;
    bool active = false;
    BufferGuard() { std::memset(&buf, 0, sizeof(buf)); }
    ~BufferGuard() { if (active) PyBuffer_Release(&buf); }
    int acquire(PyObject* o, int flags) {
        if (PyObject_GetBuffer(o, &buf, flags) == 0) { active = true; return 0; }
        return -1;
    }
};

struct SeqGuard {
    PyObject* seq = nullptr;
    ~SeqGuard() { Py_XDECREF(seq); }
    bool fast(PyObject* o, const char* msg) {
        seq = PySequence_Fast(o, msg);
        return seq != nullptr;
    }
};

// 列式批量快路径: ts/values 支持 array('d') 等缓冲, gids 支持 array('i'/'l')。
// key_table 是 gid -> 键元组 的序列; 调用前引擎应为全新状态。
static PyObject* engine_process_columns(CoreEngineObject* self, PyObject* args) {
    PyObject *tsobj = nullptr, *gidobj = nullptr, *valobj = nullptr, *keyobj = nullptr;
    if (!PyArg_ParseTuple(args, "OOOO", &tsobj, &gidobj, &valobj, &keyobj)) {
        return nullptr;
    }
    EngineState* st = self->st;
    if (st == nullptr) {
        PyErr_SetString(PyExc_RuntimeError, "engine is not initialized");
        return nullptr;
    }

    // 由 key_table 建立 gid -> Group (顺序即 gid)。
    SeqGuard kguard;
    if (!kguard.fast(keyobj, "key_table must be a sequence of key tuples")) return nullptr;
    Py_ssize_t ng = PySequence_Fast_GET_SIZE(kguard.seq);
    clear_groups(st);
    st->alerts.clear();
    st->event_count = 0;
    st->groups.reserve(static_cast<size_t>(ng));
    for (Py_ssize_t g = 0; g < ng; ++g) {
        PyObject* keypy = PySequence_Fast_GET_ITEM(kguard.seq, g);
        std::vector<std::string> key;
        if (!extract_keys(keypy, key)) return nullptr;
        Group grp;
        grp.keys = std::move(key);
        grp.key_py = keypy;
        Py_INCREF(keypy);
        apply_default_limit(grp, st);
        st->groups.push_back(std::move(grp));
    }

    // 读取 ts / value: 优先连续 double 缓冲零拷贝, 否则走序列协议。
    BufferGuard tsbuf, valbuf, gidbuf;
    const double* ts_ptr = nullptr;
    const double* val_ptr = nullptr;
    Py_ssize_t n_ts = -1, n_val = -1;

    if (PyObject_CheckBuffer(tsobj) && tsbuf.acquire(tsobj, PyBUF_CONTIG_RO) == 0) {
        if (tsbuf.buf.itemsize == static_cast<Py_ssize_t>(sizeof(double)) &&
            (tsbuf.buf.format == nullptr || std::strcmp(tsbuf.buf.format, "d") == 0)) {
            ts_ptr = static_cast<const double*>(tsbuf.buf.buf);
            n_ts = tsbuf.buf.len / static_cast<Py_ssize_t>(sizeof(double));
        } else {
            tsbuf.active = false;  // 析构不释放; 下面手动释放
            PyBuffer_Release(&tsbuf.buf);
        }
    }
    if (PyObject_CheckBuffer(valobj) && valbuf.acquire(valobj, PyBUF_CONTIG_RO) == 0) {
        if (valbuf.buf.itemsize == static_cast<Py_ssize_t>(sizeof(double)) &&
            (valbuf.buf.format == nullptr || std::strcmp(valbuf.buf.format, "d") == 0)) {
            val_ptr = static_cast<const double*>(valbuf.buf.buf);
            n_val = valbuf.buf.len / static_cast<Py_ssize_t>(sizeof(double));
        } else {
            valbuf.active = false;
            PyBuffer_Release(&valbuf.buf);
        }
    }

    SeqGuard tsseq, valseq, gidseq;
    if (ts_ptr == nullptr) {
        if (!tsseq.fast(tsobj, "timestamps must be a sequence of numbers")) return nullptr;
        n_ts = PySequence_Fast_GET_SIZE(tsseq.seq);
    }
    if (val_ptr == nullptr) {
        if (!valseq.fast(valobj, "values must be a sequence of numbers")) return nullptr;
        n_val = PySequence_Fast_GET_SIZE(valseq.seq);
    }
    if (n_ts != n_val) {
        PyErr_SetString(PyExc_ValueError, "ts/values length mismatch");
        return nullptr;
    }
    const Py_ssize_t n = n_ts;

    // gids: 优先定宽整数缓冲。
    const int32_t* gid_i32 = nullptr;
    const int64_t* gid_i64 = nullptr;
    int gid_kind = 0;  // 1=i32, 2=i64
    Py_ssize_t n_gid = -1;
    if (PyObject_CheckBuffer(gidobj) && gidbuf.acquire(gidobj, PyBUF_CONTIG_RO) == 0) {
        if (gidbuf.buf.itemsize == 4 &&
            (gidbuf.buf.format == nullptr || std::strcmp(gidbuf.buf.format, "i") == 0 ||
             std::strcmp(gidbuf.buf.format, "I") == 0)) {
            gid_i32 = static_cast<const int32_t*>(gidbuf.buf.buf);
            n_gid = gidbuf.buf.len / 4;
            gid_kind = 1;
        } else if (gidbuf.buf.itemsize == 8 &&
                   (gidbuf.buf.format == nullptr || std::strcmp(gidbuf.buf.format, "q") == 0 ||
                    std::strcmp(gidbuf.buf.format, "l") == 0 ||
                    std::strcmp(gidbuf.buf.format, "Q") == 0)) {
            gid_i64 = static_cast<const int64_t*>(gidbuf.buf.buf);
            n_gid = gidbuf.buf.len / 8;
            gid_kind = 2;
        } else {
            gidbuf.active = false;
            PyBuffer_Release(&gidbuf.buf);
        }
    }
    if (gid_kind == 0) {
        if (!gidseq.fast(gidobj, "gids must be a sequence of ints")) return nullptr;
        n_gid = PySequence_Fast_GET_SIZE(gidseq.seq);
    }
    if (n_gid != n) {
        PyErr_SetString(PyExc_ValueError, "ts/values/gids length mismatch");
        return nullptr;
    }

    for (Py_ssize_t i = 0; i < n; ++i) {
        double ts, v;
        int gid;
        if (ts_ptr != nullptr) {
            ts = ts_ptr[i];
        } else {
            ts = PyFloat_AsDouble(PySequence_Fast_GET_ITEM(tsseq.seq, i));
            if (PyErr_Occurred()) return nullptr;
        }
        if (val_ptr != nullptr) {
            v = val_ptr[i];
        } else {
            v = PyFloat_AsDouble(PySequence_Fast_GET_ITEM(valseq.seq, i));
            if (PyErr_Occurred()) return nullptr;
        }
        if (gid_kind == 1) {
            gid = static_cast<int>(gid_i32[i]);
        } else if (gid_kind == 2) {
            gid = static_cast<int>(gid_i64[i]);
        } else {
            gid = static_cast<int>(PyLong_AsLong(PySequence_Fast_GET_ITEM(gidseq.seq, i)));
            if (PyErr_Occurred()) return nullptr;
        }
        if (!std::isfinite(ts) || !std::isfinite(v)) {
            PyErr_Format(PyExc_ValueError, "column event #%zd has non-finite value", i);
            return nullptr;
        }
        if (gid < 0 || static_cast<size_t>(gid) >= st->groups.size()) {
            PyErr_Format(PyExc_IndexError, "gid %d out of range [0, %zd)",
                         gid, Py_ssize_t(st->groups.size()));
            return nullptr;
        }
        long long idx = st->event_count;
        handle_event(st, gid, idx, ts, v);
        ++st->event_count;
    }
    Py_RETURN_NONE;
}

// 构造 Python 结果: (groups, alerts)。
static PyObject* build_snapshot(EngineState* st) {
    PyObject* glist = PyList_New(static_cast<Py_ssize_t>(st->groups.size()));
    if (glist == nullptr) return nullptr;
    for (size_t gi = 0; gi < st->groups.size(); ++gi) {
        Group& g = st->groups[gi];
        PyObject* keytuple = PyTuple_New(static_cast<Py_ssize_t>(g.keys.size()));
        if (keytuple == nullptr) {
            Py_DECREF(glist);
            return nullptr;
        }
        for (size_t j = 0; j < g.keys.size(); ++j) {
            PyObject* s = PyUnicode_FromStringAndSize(g.keys[j].data(),
                                                     static_cast<Py_ssize_t>(g.keys[j].size()));
            if (s == nullptr) {
                Py_DECREF(keytuple);
                Py_DECREF(glist);
                return nullptr;
            }
            PyTuple_SET_ITEM(keytuple, static_cast<Py_ssize_t>(j), s);
        }

        PyObject* mean = Py_None;
        PyObject* variance = Py_None;
        PyObject* stddev = Py_None;
        Py_INCREF(Py_None);
        Py_INCREF(Py_None);
        Py_INCREF(Py_None);
        PyObject* qtuple = PyTuple_New(static_cast<Py_ssize_t>(st->quantiles.size()));
        if (qtuple == nullptr) {
            Py_DECREF(keytuple);
            Py_DECREF(mean); Py_DECREF(variance); Py_DECREF(stddev);
            Py_DECREF(glist);
            return nullptr;
        }

        if (g.n > 0) {
            double m = g.sum / static_cast<double>(g.n);
            double acc = 0.0;
            for (const Entry& e : g.win) {
                double d = e.v - m;
                acc += d * d;
            }
            double var = acc / static_cast<double>(g.n);
            double sd = std::sqrt(var);
            Py_DECREF(mean); Py_DECREF(variance); Py_DECREF(stddev);
            mean = PyFloat_FromDouble(m);
            variance = PyFloat_FromDouble(var);
            stddev = PyFloat_FromDouble(sd);
            if (mean == nullptr || variance == nullptr || stddev == nullptr) {
                Py_DECREF(qtuple);
                Py_XDECREF(mean); Py_XDECREF(variance); Py_XDECREF(stddev);
                Py_DECREF(keytuple);
                Py_DECREF(glist);
                return nullptr;
            }
            std::vector<double> vals;
            vals.reserve(static_cast<size_t>(g.n));
            for (const Entry& e : g.win) vals.push_back(e.v);
            std::sort(vals.begin(), vals.end());
            for (size_t qi = 0; qi < st->quantiles.size(); ++qi) {
                double qv = quantile_linear(vals, st->quantiles[qi]);
                PyObject* qf = PyFloat_FromDouble(qv);
                if (qf == nullptr) {
                    Py_DECREF(qtuple);
                    Py_DECREF(mean); Py_DECREF(variance); Py_DECREF(stddev);
                    Py_DECREF(keytuple);
                    Py_DECREF(glist);
                    return nullptr;
                }
                PyTuple_SET_ITEM(qtuple, static_cast<Py_ssize_t>(qi), qf);
            }
        } else {
            for (size_t qi = 0; qi < st->quantiles.size(); ++qi) {
                Py_INCREF(Py_None);
                PyTuple_SET_ITEM(qtuple, static_cast<Py_ssize_t>(qi), Py_None);
            }
        }

        PyObject* nobj = PyLong_FromLongLong(g.n);
        PyObject* totobj = PyLong_FromLongLong(g.total_seen);
        PyObject* rec = PyTuple_Pack(7, keytuple, nobj, totobj, mean, variance,
                                     stddev, qtuple);
        // PyTuple_Pack 会偷走各参数引用(包括新创建的 nobj/totobj 与 keytuple/qtuple)。
        if (rec == nullptr) {
            Py_XDECREF(nobj); Py_XDECREF(totobj);
            Py_DECREF(keytuple); Py_DECREF(qtuple);
            Py_DECREF(mean); Py_DECREF(variance); Py_DECREF(stddev);
            Py_DECREF(glist);
            return nullptr;
        }
        PyList_SET_ITEM(glist, static_cast<Py_ssize_t>(gi), rec);
    }

    PyObject* alist = PyList_New(static_cast<Py_ssize_t>(st->alerts.size()));
    if (alist == nullptr) {
        Py_DECREF(glist);
        return nullptr;
    }
    for (size_t ai = 0; ai < st->alerts.size(); ++ai) {
        const AlertRec& a = st->alerts[ai];
        PyObject* keytuple = PyTuple_New(static_cast<Py_ssize_t>(a.keys.size()));
        if (keytuple == nullptr) {
            Py_DECREF(glist);
            Py_DECREF(alist);
            return nullptr;
        }
        for (size_t j = 0; j < a.keys.size(); ++j) {
            PyObject* s = PyUnicode_FromStringAndSize(a.keys[j].data(),
                                                     static_cast<Py_ssize_t>(a.keys[j].size()));
            if (s == nullptr) {
                Py_DECREF(keytuple);
                Py_DECREF(glist);
                Py_DECREF(alist);
                return nullptr;
            }
            PyTuple_SET_ITEM(keytuple, static_cast<Py_ssize_t>(j), s);
        }
        PyObject* idxobj = PyLong_FromLongLong(a.index);
        PyObject* tsobj = PyFloat_FromDouble(a.ts);
        PyObject* vobj = PyFloat_FromDouble(a.value);
        PyObject* throbj = PyFloat_FromDouble(a.threshold);
        PyObject* streakobj = PyLong_FromLong(a.streak);
        const char* side_str = (a.side > 0) ? "high" : "low";
        PyObject* sideobj = PyUnicode_FromString(side_str);
        if (idxobj == nullptr || tsobj == nullptr || vobj == nullptr ||
            throbj == nullptr || streakobj == nullptr || sideobj == nullptr) {
            Py_XDECREF(idxobj); Py_XDECREF(tsobj); Py_XDECREF(vobj);
            Py_XDECREF(throbj); Py_XDECREF(streakobj); Py_XDECREF(sideobj);
            Py_DECREF(keytuple);
            Py_DECREF(glist);
            Py_DECREF(alist);
            return nullptr;
        }
        PyObject* rec = PyTuple_Pack(7, idxobj, keytuple, tsobj, vobj,
                                     sideobj, throbj, streakobj);
        if (rec == nullptr) {
            Py_DECREF(keytuple);
            Py_DECREF(glist);
            Py_DECREF(alist);
            return nullptr;
        }
        PyList_SET_ITEM(alist, static_cast<Py_ssize_t>(ai), rec);
    }

    PyObject* out = PyTuple_Pack(2, glist, alist);
    if (out == nullptr) {
        Py_DECREF(glist);
        Py_DECREF(alist);
        return nullptr;
    }
    return out;
}

static PyObject* engine_snapshot(CoreEngineObject* self, PyObject* Py_UNUSED(ignored)) {
    if (self->st == nullptr) {
        PyErr_SetString(PyExc_RuntimeError, "engine is not initialized");
        return nullptr;
    }
    return build_snapshot(self->st);
}

static PyObject* engine_reset(CoreEngineObject* self, PyObject* Py_UNUSED(ignored)) {
    if (self->st == nullptr) {
        PyErr_SetString(PyExc_RuntimeError, "engine is not initialized");
        return nullptr;
    }
    EngineState* st = self->st;
    clear_groups(st);
    st->alerts.clear();
    st->event_count = 0;
    Py_RETURN_NONE;
}

static PyObject* engine_event_count(CoreEngineObject* self, PyObject* Py_UNUSED(ignored)) {
    if (self->st == nullptr) {
        PyErr_SetString(PyExc_RuntimeError, "engine is not initialized");
        return nullptr;
    }
    return PyLong_FromLongLong(self->st->event_count);
}

// 窗口内条目净荷字节数: 每个 Entry 恰好两个 double (16 字节), 无 Python 对象。
// deque 块/容器开销另计(块粒度开销 < 几个百分点)。
static PyObject* engine_state_bytes(CoreEngineObject* self, PyObject* Py_UNUSED(ignored)) {
    if (self->st == nullptr) {
        PyErr_SetString(PyExc_RuntimeError, "engine is not initialized");
        return nullptr;
    }
    size_t total = 0;
    for (const Group& g : self->st->groups) {
        total += static_cast<size_t>(g.n) * sizeof(Entry);
    }
    return PyLong_FromSize_t(total);
}

static PyObject* engine_repr(CoreEngineObject* self) {
    if (self->st == nullptr) return PyUnicode_FromString("CoreEngine(<uninitialized>)");
    return PyUnicode_FromFormat("CoreEngine(groups=%zd, alerts=%zd, events=%lld, window=%.6g)",
                                (Py_ssize_t)self->st->groups.size(),
                                (Py_ssize_t)self->st->alerts.size(),
                                self->st->event_count, self->st->window_sec);
}

static PyMethodDef engine_methods[] = {
    {"process", reinterpret_cast<PyCFunction>(engine_process), METH_O,
     "process(events) -> None; feed an iterable of (ts, group_keys, value) tuples"},
    {"process_columns", reinterpret_cast<PyCFunction>(engine_process_columns),
     METH_VARARGS,
     "process_columns(ts, gids, values, key_table) -> None; columnar fast path"},
    {"snapshot", reinterpret_cast<PyCFunction>(engine_snapshot), METH_NOARGS,
     "snapshot() -> (group_records, alert_records)"},
    {"reset", reinterpret_cast<PyCFunction>(engine_reset), METH_NOARGS,
     "reset all accumulated state (config kept)"},
    {"event_count", reinterpret_cast<PyCFunction>(engine_event_count), METH_NOARGS,
     "return the total number of events processed across all batches"},
    {"state_bytes", reinterpret_cast<PyCFunction>(engine_state_bytes), METH_NOARGS,
     "return raw bytes occupied by live window entries (2 doubles per entry)"},
    {nullptr, nullptr, 0, nullptr}
};

static PyTypeObject CoreEngineType = {
    PyVarObject_HEAD_INIT(nullptr, 0)
};

static struct PyModuleDef core_module = {
    PyModuleDef_HEAD_INIT,
    "sensor_window." SW_STR(CORE_MODULE_NAME),
    "High-performance sliding-window statistics and consecutive-breach alerting core (C++17).",
    -1,
    nullptr,
    nullptr,
    nullptr,
    nullptr,
    nullptr
};

PyMODINIT_FUNC SW_PASTE(PyInit_, CORE_MODULE_NAME)(void) {
    CoreEngineType.tp_name = "sensor_window._core.Engine";
    CoreEngineType.tp_basicsize = sizeof(CoreEngineObject);
    CoreEngineType.tp_itemsize = 0;
    CoreEngineType.tp_flags = Py_TPFLAGS_DEFAULT | Py_TPFLAGS_BASETYPE;
    CoreEngineType.tp_doc = "Native sliding-window engine (see sensor_window.FastWindowEngine)";
    CoreEngineType.tp_new = PyType_GenericNew;
    CoreEngineType.tp_init = reinterpret_cast<initproc>(engine_init);
    CoreEngineType.tp_dealloc = reinterpret_cast<destructor>(engine_dealloc);
    CoreEngineType.tp_repr = reinterpret_cast<reprfunc>(engine_repr);
    CoreEngineType.tp_methods = engine_methods;
    if (PyType_Ready(&CoreEngineType) < 0) return nullptr;

    PyObject* m = PyModule_Create(&core_module);
    if (m == nullptr) return nullptr;
    Py_INCREF(&CoreEngineType);
    if (PyModule_AddObject(m, "Engine", reinterpret_cast<PyObject*>(&CoreEngineType)) < 0) {
        Py_DECREF(&CoreEngineType);
        Py_DECREF(m);
        return nullptr;
    }
    PyModule_AddStringConstant(m, "__version__", "1.0.0");
    return m;
}

}  // namespace sw
