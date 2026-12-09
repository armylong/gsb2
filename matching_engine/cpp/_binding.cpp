// matching_engine/cpp/_binding.cpp
//
// _fastengine C 扩展的 CPython 绑定层。
// 负责输入事件的整型化与结构校验（口径与 reference.py 完全对齐），
// 撮合逻辑全部委托给 engine.h 的 me::Engine。

#define PY_SSIZE_T_CLEAN
#include <Python.h>

#include <new>
#include <string>

#include "engine.h"

namespace {

// Python 对象 -> int64。
// - 非整型：返回 INT64_MIN 哨兵（参考引擎同样拒绝）；
// - 整型但超出 int64：按 2^64 位宽有符号截断，保证大整数事件在两套
//   引擎里产生确定性、可比对的拒绝记录。
// 热路径内联：先尝试无溢出快路径，溢出才走通用大数处理。
static inline int64_t as_int64(PyObject* o) {
    if (!PyLong_Check(o)) return me::INT64_MIN_T;
    long long v = PyLong_AsLongLong(o);
    if (v != -1 || !PyErr_Occurred()) return (int64_t)v;
    // -1 + 异常：可能是真正的 -1 之外的溢出 / 类型错误
    PyErr_Clear();
    if (PyLong_Check(o)) {
        PyObject* mask = PyLong_FromUnsignedLongLong(~0ULL);
        PyObject* masked = PyNumber_And(o, mask);
        uint64_t u = PyLong_AsUnsignedLongLongMask(masked);
        Py_DECREF(mask);
        Py_DECREF(masked);
        return (int64_t)u;
    }
    return me::INT64_MIN_T;
}

// 直接从 tuple / list 取元素（热路径避免 PySequence_Fast 的协议查询）
static inline PyObject* fast_getitem(PyObject* ev, Py_ssize_t i) {
    if (PyTuple_Check(ev)) return PyTuple_GET_ITEM(ev, i);
    return PyList_GET_ITEM(ev, i);
}

static inline Py_ssize_t fast_size(PyObject* ev) {
    if (PyTuple_Check(ev)) return PyTuple_GET_SIZE(ev);
    if (PyList_Check(ev)) return PyList_GET_SIZE(ev);
    return -1;
}

struct FastEngineCore {
    PyObject_HEAD
    me::Engine* engine;
    bool record_snapshots;
};

extern PyTypeObject FastEngineCoreType;  // 前置声明，下方完整定义

PyObject* make_trade(const me::Trade& t) {    return Py_BuildValue("(llllll)", (long long)t.seq,
                         (long long)t.taker_id, (long long)t.maker_id,
                         (long long)t.side, (long long)t.price,
                         (long long)t.qty);
}

PyObject* make_reject(const me::Reject& r) {
    return Py_BuildValue("(lll)", (long long)r.seq,
                         (long long)r.order_id, (long long)r.reason);
}

PyObject* make_snapshot(const me::Snapshot& s) {
    PyObject* bids = PyList_New(0);
    PyObject* asks = PyList_New(0);
    if (!bids || !asks) { Py_XDECREF(bids); Py_XDECREF(asks); return nullptr; }
    for (const auto& kv : s.bids) {
        PyObject* t = Py_BuildValue("(ll)", (long long)kv.first,
                                    (long long)kv.second);
        if (!t || PyList_Append(bids, t) < 0) { Py_DECREF(t); goto fail; }
        Py_DECREF(t);
    }
    for (const auto& kv : s.asks) {
        PyObject* t = Py_BuildValue("(ll)", (long long)kv.first,
                                    (long long)kv.second);
        if (!t || PyList_Append(asks, t) < 0) { Py_DECREF(t); goto fail; }
        Py_DECREF(t);
    }
    return Py_BuildValue("(lNN)", (long long)s.seq, bids, asks);
fail:
    Py_DECREF(bids);
    Py_DECREF(asks);
    return nullptr;
}

// ---------------- 方法实现 ----------------

int FastEngine_init(FastEngineCore* self, PyObject* args, PyObject* kw) {
    int record = 0;
    static const char* kwlist[] = {"record_snapshots", nullptr};
    if (!PyArg_ParseTupleAndKeywords(args, kw, "|p",
                                     const_cast<char**>(kwlist), &record))
        return -1;
    self->record_snapshots = record;
    try {
        self->engine = new me::Engine(record != 0);
    } catch (const std::exception& e) {
        PyErr_SetString(PyExc_MemoryError, e.what());
        return -1;
    }
    return 0;
}

void FastEngine_dealloc(FastEngineCore* self) {
    delete self->engine;
    Py_TYPE(self)->tp_free((PyObject*)self);
}

PyObject* FastEngine_run(FastEngineCore* self, PyObject* arg) {
    PyObject* seq = PySequence_Fast(arg, "events must be a sequence");
    if (!seq) return nullptr;
    Py_ssize_t n = PySequence_Fast_GET_SIZE(seq);
    me::Engine* eng = self->engine;

    for (Py_ssize_t i = 0; i < n; ++i) {
        PyObject* ev = PySequence_Fast_GET_ITEM(seq, i);

        // 热路径：事件为 tuple / list 时直接按槽取元素，零协议查询
        Py_ssize_t m = fast_size(ev);
        bool bad = (m != 6);
        int64_t vals[6] = {me::INT64_MIN_T, me::INT64_MIN_T,
                           me::INT64_MIN_T, me::INT64_MIN_T,
                           me::INT64_MIN_T, me::INT64_MIN_T};
        if (m >= 0) {
            Py_ssize_t lim = m < 6 ? m : 6;
            for (Py_ssize_t k = 0; k < lim; ++k)
                vals[k] = as_int64(fast_getitem(ev, k));
            if (m == 6) {
                for (int k = 0; k < 6; ++k)
                    if (vals[k] == me::INT64_MIN_T) { bad = true; break; }
            }
        }
        // 非 tuple/list（如 None、自定义序列）：回退通用协议，
        // 能解包则按同样规则提取，否则整体判 BAD_EVENT
        if (m < 0) {
            PyObject* tup = PySequence_Fast(ev, "");
            if (tup == nullptr) {
                PyErr_Clear();  // 非序列 -> BAD_EVENT，不中断回放
            } else {
                Py_ssize_t mm = PySequence_Fast_GET_SIZE(tup);
                Py_ssize_t lim = mm < 6 ? mm : 6;
                for (Py_ssize_t k = 0; k < lim; ++k)
                    vals[k] = as_int64(PySequence_Fast_GET_ITEM(tup, k));
                if (mm != 6) bad = true;
                else {
                    for (int k = 0; k < 6; ++k)
                        if (vals[k] == me::INT64_MIN_T) {
                            bad = true; break;
                        }
                }
                Py_DECREF(tup);
            }
        }

        eng->process(vals[0], vals[1], vals[2], vals[3],
                     vals[4], vals[5], bad);
    }
    Py_DECREF(seq);
    Py_RETURN_NONE;
}

PyObject* FastEngine_reset(FastEngineCore* self, PyObject*) {
    self->engine->reset();
    Py_RETURN_NONE;
}

// 把一列 Python 整型序列物化为连续 int64 缓冲。
// 优先 buffer 协议零拷贝（array('q')、numpy int64 等）；否则逐元素转换。
struct ColumnBuf {
    std::vector<int64_t> storage;
    const int64_t* ptr = nullptr;
    Py_buffer buf = {};
    bool holds_buffer = false;

    void release() {
        if (holds_buffer) {
            PyBuffer_Release(&buf);
            holds_buffer = false;
        }
    }
};

static bool materialize_column(PyObject* obj, Py_ssize_t expect,
                               ColumnBuf& out) {
    // 零拷贝路径：对象直接暴露连续的 int64 buffer，手动持有直到回放结束
    Py_buffer buffer;
    if (PyObject_GetBuffer(obj, &buffer,
                           PyBUF_ND | PyBUF_C_CONTIGUOUS) == 0) {
        bool int64_fmt = buffer.format != nullptr &&
                         (buffer.format[0] == 'q' ||
                          buffer.format[0] == 'l') &&
                         buffer.itemsize == (Py_ssize_t)sizeof(int64_t);
        if (int64_fmt &&
            buffer.len == expect * (Py_ssize_t)sizeof(int64_t)) {
            out.buf = buffer;
            out.ptr = (const int64_t*)buffer.buf;
            out.holds_buffer = true;
            return true;
        }
        PyBuffer_Release(&buffer);
    }
    PyErr_Clear();

    // 回退路径：序列逐元素转 int64，拷入自有 storage
    PyObject* seq = PySequence_Fast(obj, "column must be a sequence");
    if (!seq) return false;
    Py_ssize_t m = PySequence_Fast_GET_SIZE(seq);
    if (m != expect) {
        Py_DECREF(seq);
        PyErr_Format(PyExc_ValueError,
                     "column length %zd != event count %zd", m, expect);
        return false;
    }
    out.storage.resize((size_t)m);
    for (Py_ssize_t k = 0; k < m; ++k)
        out.storage[k] = as_int64(PySequence_Fast_GET_ITEM(seq, k));
    Py_DECREF(seq);
    out.ptr = out.storage.data();
    return true;
}

PyObject* FastEngine_run_columns(FastEngineCore* self, PyObject* args) {
    PyObject *c_et, *c_id, *c_side, *c_otype, *c_price, *c_qty;
    if (!PyArg_ParseTuple(args, "(OOOOOO)", &c_et, &c_id, &c_side,
                          &c_otype, &c_price, &c_qty))
        return nullptr;
    PyObject* cols[6] = {c_et, c_id, c_side, c_otype, c_price, c_qty};

    Py_ssize_t n = PySequence_Size(c_id);
    if (n < 0) return nullptr;

    ColumnBuf bufs[6];
    for (int k = 0; k < 6; ++k) {
        if (!materialize_column(cols[k], n, bufs[k])) {
            for (int j = 0; j < k; ++j) bufs[j].release();
            return nullptr;
        }
    }

    // 核心逐元素判定哨兵（INT64_MIN）即 BAD_EVENT，无需预扫描；
    // 列式入口所有列等长且为整型，结构坏标记恒为 false。
    self->engine->run_arrays(
        bufs[0].ptr, bufs[1].ptr, bufs[2].ptr, bufs[3].ptr,
        bufs[4].ptr, bufs[5].ptr, nullptr, (size_t)n);

    for (int k = 0; k < 6; ++k) bufs[k].release();
    Py_RETURN_NONE;
}

PyObject* FastEngine_result(FastEngineCore* self, PyObject*) {
    const auto& tr = self->engine->trades();
    const auto& rj = self->engine->rejects();
    const auto& sn = self->engine->snapshots();

    PyObject* trades = PyList_New((Py_ssize_t)tr.size());
    PyObject* rejects = PyList_New((Py_ssize_t)rj.size());
    PyObject* snaps = PyList_New((Py_ssize_t)sn.size());
    if (!trades || !rejects || !snaps) goto fail;

    for (size_t i = 0; i < tr.size(); ++i) {
        PyObject* t = make_trade(tr[i]);
        if (!t) goto fail;
        PyList_SET_ITEM(trades, (Py_ssize_t)i, t);
    }
    for (size_t i = 0; i < rj.size(); ++i) {
        PyObject* t = make_reject(rj[i]);
        if (!t) goto fail;
        PyList_SET_ITEM(rejects, (Py_ssize_t)i, t);
    }
    for (size_t i = 0; i < sn.size(); ++i) {
        PyObject* t = make_snapshot(sn[i]);
        if (!t) goto fail;
        PyList_SET_ITEM(snaps, (Py_ssize_t)i, t);
    }
    return Py_BuildValue("{s:Ns:Ns:N}",
                         "trades", trades,
                         "rejects", rejects,
                         "snapshots", snaps);
fail:
    Py_XDECREF(trades);
    Py_XDECREF(rejects);
    Py_XDECREF(snaps);
    return nullptr;
}

PyObject* FastEngine_book(FastEngineCore* self, PyObject*) {
    std::vector<std::pair<int64_t, int64_t>> bids, asks;
    self->engine->book(bids, asks);
    PyObject* pb = PyList_New(0);
    PyObject* pa = PyList_New(0);
    if (!pb || !pa) { Py_XDECREF(pb); Py_XDECREF(pa); return nullptr; }
    for (const auto& kv : bids) {
        PyObject* t = Py_BuildValue("(ll)", (long long)kv.first,
                                    (long long)kv.second);
        if (!t || PyList_Append(pb, t) < 0) { Py_XDECREF(t); goto fail; }
        Py_DECREF(t);
    }
    for (const auto& kv : asks) {
        PyObject* t = Py_BuildValue("(ll)", (long long)kv.first,
                                    (long long)kv.second);
        if (!t || PyList_Append(pa, t) < 0) { Py_XDECREF(t); goto fail; }
        Py_DECREF(t);
    }
    return Py_BuildValue("(NN)", pb, pa);
fail:
    Py_DECREF(pb);
    Py_DECREF(pa);
    return nullptr;
}

PyObject* FastEngine_orders(FastEngineCore* self, PyObject*) {
    auto v = self->engine->active_orders();
    PyObject* d = PyDict_New();
    if (!d) return nullptr;
    for (const auto& o : v) {
        // 与参考口径一致：(side, TYPE_LIMIT, price, qty, seq)
        PyObject* lst = Py_BuildValue("(lllll)", (long long)o.side,
                                      (long long)me::TYPE_LIMIT,
                                      (long long)o.price,
                                      (long long)o.qty,
                                      (long long)o.seq);
        if (!lst) { Py_DECREF(d); return nullptr; }
        PyObject* key = PyLong_FromLongLong((long long)o.id);
        if (!key) { Py_DECREF(lst); Py_DECREF(d); return nullptr; }
        if (PyDict_SetItem(d, key, lst) < 0) {
            Py_DECREF(lst); Py_DECREF(key); Py_DECREF(d);
            return nullptr;
        }
        Py_DECREF(lst);
        Py_DECREF(key);
    }
    return d;
}

PyMethodDef FastEngine_methods[] = {
    {"run", (PyCFunction)FastEngine_run, METH_O,
     "run(events) -> None；批量回放事件序列（逐事件 tuple/list 入口）"},
    {"run_columns", (PyCFunction)FastEngine_run_columns, METH_VARARGS,
     "run_columns((et,id,side,type,price,qty)) -> None；"
     "列式批量入口，6 个等长整型序列，最高吞吐"},
    {"reset", (PyCFunction)FastEngine_reset, METH_NOARGS,
     "reset() -> None；清空全部引擎状态"},
    {"result", (PyCFunction)FastEngine_result, METH_NOARGS,
     "result() -> {'trades':..., 'rejects':..., 'snapshots':...}"},
    {"get_book", (PyCFunction)FastEngine_book, METH_NOARGS,
     "get_book() -> (bids, asks)"},
    {"get_orders", (PyCFunction)FastEngine_orders, METH_NOARGS,
     "get_orders() -> {order_id: [side, type, price, qty, seq]}"},
    {nullptr, nullptr, 0, nullptr},
};

PyTypeObject FastEngineCoreType = {
    PyVarObject_HEAD_INIT(nullptr, 0)
    .tp_name = "_fastengine.FastEngineCore",
    .tp_basicsize = sizeof(FastEngineCore),
    .tp_dealloc = (destructor)FastEngine_dealloc,
    .tp_flags = Py_TPFLAGS_DEFAULT,
    .tp_doc = "C++ 撮合回放引擎核心",
    .tp_methods = FastEngine_methods,
    .tp_init = (initproc)FastEngine_init,
    .tp_new = PyType_GenericNew,
};

PyModuleDef fastengine_module = {
    PyModuleDef_HEAD_INIT,
    "_fastengine",
    "高性能本地撮合回放引擎 C++ 扩展",
    -1,
    nullptr, nullptr, nullptr, nullptr, nullptr,
};

}  // namespace

PyMODINIT_FUNC PyInit__fastengine(void) {
    if (PyType_Ready(&FastEngineCoreType) < 0) return nullptr;
    PyObject* m = PyModule_Create(&fastengine_module);
    if (!m) return nullptr;
    Py_INCREF(&FastEngineCoreType);
    if (PyModule_AddObject(m, "FastEngineCore",
                           (PyObject*)&FastEngineCoreType) < 0) {
        Py_DECREF(&FastEngineCoreType);
        Py_DECREF(m);
        return nullptr;
    }
    return m;
}
