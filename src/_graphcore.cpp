/*
 * _graphcore.cpp -- CPython extension module exposing the native graph core.
 *
 * Public object:
 *   Graph(n, edges)   immutable graph view built from a sequence of
 *                     (u, v, w) triples.
 *
 * Methods: shortest_paths(sources), single_source_shortest_paths(source),
 * batch_shortest_paths(sources), sccs(), scc_count(), is_dag(),
 * critical_path().
 *
 * Edge parsing and result marshalling happen here; the algorithms live in
 * graphcore.hpp and never allocate per query.
 */
#define PY_SSIZE_T_CLEAN
#include <Python.h>

#include <atomic>
#include <cstring>
#include <exception>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include "graphcore.hpp"

namespace {

void translate_exception(const std::exception &e);

/* C++ exceptions must never unwind into a CPython frame: that aborts the
 * interpreter. Every entry point that can allocate runs inside guarded_bool /
 * guarded_ptr, which convert exceptions into Python errors. */
template <class F>
bool guarded_bool(F &&fn) {
    try {
        return fn();
    } catch (const std::bad_alloc &) {
        PyErr_NoMemory();
        return false;
    } catch (const std::exception &e) {
        translate_exception(e);
        return false;
    } catch (...) {
        PyErr_SetString(PyExc_RuntimeError, "internal error in graphcore");
        return false;
    }
}

template <class F>
PyObject *guarded_ptr(F &&fn) {
    try {
        return fn();
    } catch (const std::bad_alloc &) {
        PyErr_NoMemory();
        return nullptr;
    } catch (const std::exception &e) {
        translate_exception(e);
        return nullptr;
    } catch (...) {
        PyErr_SetString(PyExc_RuntimeError, "internal error in graphcore");
        return nullptr;
    }
}

/* --------------------------------------------------------- edge parsing */

/* Accept a sequence of (u, v, w) triples, tolerating tuples, lists and any
 * other iterable. Raises ValueError for out-of-range vertices / non-finite
 * weights and TypeError for malformed shapes. */
bool parse_edges_impl(PyObject *seq, uint32_t n, std::vector<gc::Edge> &out) {
    PyObject *fast = PySequence_Fast(seq, "edges must be an iterable of (u, v, w) triples");
    if (fast == nullptr) return false;
    const Py_ssize_t rows = PySequence_Fast_GET_SIZE(fast);
    out.clear();
    out.reserve(static_cast<size_t>(rows));
    bool ok = true;
    for (Py_ssize_t i = 0; i < rows && ok; ++i) {
        PyObject *row = PySequence_Fast_GET_ITEM(fast, i);
        PyObject *trip = PySequence_Fast(row, "each edge must be a (u, v, w) triple");
        if (trip == nullptr) {
            ok = false;
            break;
        }
        if (PySequence_Fast_GET_SIZE(trip) != 3) {
            PyErr_Format(PyExc_TypeError, "edge %zd does not have 3 items (u, v, w)", i);
            Py_DECREF(trip);
            ok = false;
            break;
        }
        PyObject *fu = PySequence_Fast_GET_ITEM(trip, 0);
        PyObject *fv = PySequence_Fast_GET_ITEM(trip, 1);
        PyObject *fw = PySequence_Fast_GET_ITEM(trip, 2);
        Py_INCREF(fu); Py_INCREF(fv); Py_INCREF(fw);

        long long u = PyLong_AsLongLong(fu);
        long long v = 0;
        double w = 0.0;
        if (u == -1 && PyErr_Occurred()) {
            PyErr_Clear();
            PyErr_Format(PyExc_TypeError, "edge %zd: source vertex is not an integer", i);
            ok = false;
        } else if (u < 0 || static_cast<unsigned long long>(u) >= static_cast<unsigned long long>(n)) {
            PyErr_Format(PyExc_ValueError, "edge %zd: source vertex out of range", i);
            ok = false;
        } else {
            v = PyLong_AsLongLong(fv);
            if (v == -1 && PyErr_Occurred()) {
                PyErr_Clear();
                PyErr_Format(PyExc_TypeError, "edge %zd: destination vertex is not an integer", i);
                ok = false;
            } else if (v < 0 || static_cast<unsigned long long>(v) >= static_cast<unsigned long long>(n)) {
                PyErr_Format(PyExc_ValueError, "edge %zd: destination vertex out of range", i);
                ok = false;
            } else {
                w = PyFloat_AsDouble(fw);
                if (w == -1.0 && PyErr_Occurred()) {
                    PyErr_Format(PyExc_TypeError, "edge %zd: weight is not a number", i);
                    ok = false;
                } else if (w != w || w == HUGE_VAL || w == -HUGE_VAL) {
                    PyErr_Format(PyExc_ValueError, "edge %zd: weight must be finite", i);
                    ok = false;
                }
            }
        }
        if (ok) {
            out.push_back(gc::Edge{static_cast<uint32_t>(u), static_cast<uint32_t>(v), w});
        }
        Py_DECREF(fu); Py_DECREF(fv); Py_DECREF(fw);
        Py_DECREF(trip);
    }
    Py_DECREF(fast);
    return ok;
}

/* Convert an int or an iterable of ints into vertex ids. */
bool parse_sources_impl(PyObject *obj, uint32_t n, std::vector<uint32_t> &out) {
    out.clear();
    if (PyLong_Check(obj)) {
        const long long s = PyLong_AsLongLong(obj);
        if (s == -1 && PyErr_Occurred()) return false;
        if (s < 0 || static_cast<unsigned long long>(s) >= static_cast<unsigned long long>(n)) {
            PyErr_SetString(PyExc_ValueError, "source vertex out of range");
            return false;
        }
        out.push_back(static_cast<uint32_t>(s));
        return true;
    }
    PyObject *fast = PySequence_Fast(obj, "sources must be an int or an iterable of ints");
    if (fast == nullptr) return false;
    const Py_ssize_t cnt = PySequence_Fast_GET_SIZE(fast);
    out.reserve(static_cast<size_t>(cnt));
    bool ok = true;
    for (Py_ssize_t i = 0; i < cnt && ok; ++i) {
        PyObject *item = PySequence_Fast_GET_ITEM(fast, i);
        const long long s = PyLong_AsLongLong(item);
        if (s == -1 && PyErr_Occurred()) {
            PyErr_Clear();
            PyErr_Format(PyExc_TypeError, "source %zd is not an integer", i);
            ok = false;
        } else if (s < 0 || static_cast<unsigned long long>(s) >= static_cast<unsigned long long>(n)) {
            PyErr_Format(PyExc_ValueError, "source %zd out of range", i);
            ok = false;
        } else {
            out.push_back(static_cast<uint32_t>(s));
        }
    }
    Py_DECREF(fast);
    return ok;
}

/* Decode an integer sequence into vertex ids. Supports any sequence of Python
 * ints; memoryview/array input is handled through the same path. */
bool parse_vertex_array_impl(PyObject *obj, uint32_t n, const char *what,
                             std::vector<uint32_t> &out) {
    if (!PySequence_Check(obj)) {
        PyErr_Format(PyExc_TypeError, "%s must be a sequence of integers", what);
        return false;
    }
    const Py_ssize_t cnt = PySequence_Size(obj);
    if (cnt < 0) return false;
    out.resize(static_cast<size_t>(cnt));
    for (Py_ssize_t i = 0; i < cnt; ++i) {
        PyObject *item = PySequence_GetItem(obj, i);
        if (item == nullptr) return false;
        const long long s = PyLong_AsLongLong(item);
        Py_DECREF(item);
        if (s == -1 && PyErr_Occurred()) {
            PyErr_Clear();
            PyErr_Format(PyExc_TypeError, "%s[%zd] is not an integer", what, i);
            return false;
        }
        if (s < 0 || static_cast<unsigned long long>(s) >= static_cast<unsigned long long>(n)) {
            PyErr_Format(PyExc_ValueError, "%s[%zd] is out of range", what, i);
            return false;
        }
        out[static_cast<size_t>(i)] = static_cast<uint32_t>(s);
    }
    return true;
}

/* Decode a numeric sequence into weights. */
bool parse_weight_array_impl(PyObject *obj, std::vector<double> &out) {
    if (!PySequence_Check(obj)) {
        PyErr_SetString(PyExc_TypeError, "w must be a sequence of numbers");
        return false;
    }
    const Py_ssize_t cnt = PySequence_Size(obj);
    if (cnt < 0) return false;
    out.resize(static_cast<size_t>(cnt));
    for (Py_ssize_t i = 0; i < cnt; ++i) {
        PyObject *item = PySequence_GetItem(obj, i);
        if (item == nullptr) return false;
        const double w = PyFloat_AsDouble(item);
        Py_DECREF(item);
        if (w == -1.0 && PyErr_Occurred()) {
            PyErr_Format(PyExc_TypeError, "w[%zd] is not a number", i);
            return false;
        }
        if (w != w || w == HUGE_VAL || w == -HUGE_VAL) {
            PyErr_Format(PyExc_ValueError, "w[%zd] is not finite", i);
            return false;
        }
        out[static_cast<size_t>(i)] = w;
    }
    return true;
}

PyObject *doubles_to_list(const double *buf, uint32_t n) {
    PyObject *lst = PyList_New(static_cast<Py_ssize_t>(n));
    if (lst == nullptr) return nullptr;
    for (uint32_t i = 0; i < n; ++i) {
        PyObject *x = PyFloat_FromDouble(buf[i]);
        if (x == nullptr) {
            Py_DECREF(lst);
            return nullptr;
        }
        PyList_SET_ITEM(lst, static_cast<Py_ssize_t>(i), x);
    }
    return lst;
}

void translate_exception(const std::exception &e) {
    if (dynamic_cast<const std::invalid_argument *>(&e) != nullptr) {
        PyErr_SetString(PyExc_ValueError, e.what());
    } else {
        PyErr_SetString(PyExc_RuntimeError, e.what());
    }
}

const char *kNegativeCycleMsg = "graph contains a reachable negative cycle";

/* Public, exception-safe entry points used by the type methods. */
bool parse_edges(PyObject *seq, uint32_t n, std::vector<gc::Edge> &out) {
    return guarded_bool([&]() { return parse_edges_impl(seq, n, out); });
}

bool parse_sources(PyObject *obj, uint32_t n, std::vector<uint32_t> &out) {
    return guarded_bool([&]() { return parse_sources_impl(obj, n, out); });
}

bool parse_vertex_array(PyObject *obj, uint32_t n, const char *what,
                        std::vector<uint32_t> &out) {
    return guarded_bool([&]() { return parse_vertex_array_impl(obj, n, what, out); });
}

bool parse_weight_array(PyObject *obj, std::vector<double> &out) {
    return guarded_bool([&]() { return parse_weight_array_impl(obj, out); });
}

}  // namespace

/* ------------------------------------------------------------- Graph type */

typedef struct {
    PyObject_HEAD
    gc::GraphData *gd;
} GraphObject;

static int Graph_init_(GraphObject *self, PyObject *args, PyObject *kwds) {
    static const char *kwlist[] = {"n", "edges", nullptr};
    PyObject *n_obj = nullptr;
    PyObject *edges_obj = nullptr;
    if (!PyArg_ParseTupleAndKeywords(args, kwds, "OO:Graph", const_cast<char **>(kwlist),
                                     &n_obj, &edges_obj)) {
        return -1;
    }
    long long n_ll = PyLong_AsLongLong(n_obj);
    if (n_ll == -1 && PyErr_Occurred()) {
        PyErr_Clear();
        PyErr_SetString(PyExc_TypeError, "n must be an integer");
        return -1;
    }
    if (n_ll < 0 || static_cast<unsigned long long>(n_ll) > 0xffffffffull) {
        PyErr_SetString(PyExc_ValueError, "n must be in [0, 2**32 - 1]");
        return -1;
    }
    const uint32_t n = static_cast<uint32_t>(n_ll);

    std::vector<gc::Edge> edges;
    if (!parse_edges(edges_obj, n, edges)) return -1;

    gc::GraphData *fresh = nullptr;
    try {
        fresh = new gc::GraphData();
        fresh->build(n, edges);
    } catch (const std::bad_alloc &) {
        delete fresh;
        PyErr_NoMemory();
        return -1;
    } catch (const std::exception &e) {
        delete fresh;
        translate_exception(e);
        return -1;
    }
    delete self->gd;
    self->gd = fresh;
    return 0;
}

static PyObject *Graph_new_(PyTypeObject *type, PyObject *args, PyObject *kwds) {
    GraphObject *self = reinterpret_cast<GraphObject *>(type->tp_alloc(type, 0));
    if (self == nullptr) return nullptr;
    self->gd = nullptr;
    if (Graph_init_(self, args, kwds) < 0) {
        Py_DECREF(self);
        return nullptr;
    }
    return reinterpret_cast<PyObject *>(self);
}

static void Graph_dealloc_(GraphObject *self) {
    delete self->gd;
    self->gd = nullptr;
    Py_TYPE(self)->tp_free(reinterpret_cast<PyObject *>(self));
}

/* -- accessors -------------------------------------------------------- */

static PyObject *Graph_get_n(GraphObject *self, void *) {
    return PyLong_FromUnsignedLong(self->gd->n);
}

static PyObject *Graph_get_m(GraphObject *self, void *) {
    return PyLong_FromUnsignedLongLong(self->gd->m);
}

static PyObject *Graph_get_has_neg(GraphObject *self, void *) {
    return PyBool_FromLong(self->gd->has_negative ? 1 : 0);
}

static PyObject *Graph_get_min_weight(GraphObject *self, void *) {
    return PyFloat_FromDouble(self->gd->min_weight);
}

static PyObject *Graph_is_dag(GraphObject *self, PyObject *) {
    return PyBool_FromLong(self->gd->acyclic ? 1 : 0);
}

static PyObject *Graph_scc_count(GraphObject *self, PyObject *) {
    return guarded_ptr([&]() -> PyObject * {
        self->gd->ensure_scc();
        return PyLong_FromUnsignedLong(self->gd->ncomp);
    });
}

/* -- shortest paths --------------------------------------------------- */

static PyObject *do_shortest(GraphObject *self, const std::vector<uint32_t> &srcs,
                             std::vector<double> &buf, gc::DijkstraScratch &sc) {
    gc::GraphData *gd = self->gd;
    return guarded_ptr([&]() -> PyObject * {
        buf.resize(gd->n);
        if (!gd->shortest_paths(srcs, buf.data(), sc)) {
            PyErr_SetString(PyExc_ValueError, kNegativeCycleMsg);
            return nullptr;
        }
        return doubles_to_list(buf.data(), gd->n);
    });
}

static PyObject *Graph_shortest_paths(GraphObject *self, PyObject *arg) {
    std::vector<uint32_t> srcs;
    if (!parse_sources(arg, self->gd->n, srcs)) return nullptr;
    return do_shortest(self, srcs, self->gd->out_dist, self->gd->scratch_for(0));
}

/* Keyword-friendly wrapper: shortest_paths(sources=...) is handy in analysis
 * code; the positional form is unchanged. */
static PyObject *Graph_shortest_paths_kw(GraphObject *self, PyObject *args, PyObject *kwds) {
    static const char *kwlist[] = {"sources", nullptr};
    PyObject *arg = nullptr;
    if (!PyArg_ParseTupleAndKeywords(args, kwds, "O:shortest_paths",
                                     const_cast<char **>(kwlist), &arg)) {
        return nullptr;
    }
    return Graph_shortest_paths(self, arg);
}

/* Batch form: one distance list per source.
 *
 * Each worker owns its scratch and output buffer and writes whole result
 * lists (slot i only, index i claimed through an atomic counter), so the
 * result list is never mutated concurrently. The GIL is released for the
 * compute phase; workers reacquire it only to build their list. */
static PyObject *Graph_batch_shortest_paths(GraphObject *self, PyObject *arg) {
    std::vector<uint32_t> srcs;
    if (!parse_sources(arg, self->gd->n, srcs)) return nullptr;
    const size_t cnt = srcs.size();
    const uint32_t n = self->gd->n;
    PyObject *result = PyList_New(static_cast<Py_ssize_t>(cnt));
    if (result == nullptr) return nullptr;

    gc::GraphData *gd = self->gd;
    std::atomic<int> fail{0};
    std::atomic<size_t> next{0};

    unsigned workers = std::thread::hardware_concurrency();
    if (workers == 0) workers = 4;
    if (workers > cnt) workers = static_cast<unsigned>(cnt);
    if (workers < 2) workers = 1;

    std::vector<std::thread> pool;
    pool.reserve(workers);
    try {
        for (unsigned w = 0; w < workers; ++w) {
            pool.emplace_back([&]() {
                gc::DijkstraScratch sc;
                sc.init(n);
                std::vector<double> buf(n);
                while (fail.load(std::memory_order_relaxed) == 0) {
                    const size_t i = next.fetch_add(1, std::memory_order_relaxed);
                    if (i >= cnt) break;
                    bool ok = false;
                    try {
                        ok = gd->shortest_paths({srcs[i]}, buf.data(), sc);
                    } catch (const std::bad_alloc &) {
                        fail.store(2, std::memory_order_relaxed);
                        break;
                    } catch (const std::exception &) {
                        fail.store(1, std::memory_order_relaxed);
                        break;
                    }
                    if (!ok) {
                        fail.store(1, std::memory_order_relaxed);
                        break;
                    }
                    PyGILState_STATE gst = PyGILState_Ensure();
                    PyObject *lst = doubles_to_list(buf.data(), n);
                    if (lst == nullptr) fail.store(2, std::memory_order_relaxed);
                    else PyList_SET_ITEM(result, static_cast<Py_ssize_t>(i), lst);
                    PyGILState_Release(gst);
                }
            });
        }
    } catch (const std::system_error &) {
        /* Thread creation failed: fall back to a single worker. */
        for (auto &t : pool) {
            if (t.joinable()) t.join();
        }
        pool.clear();
        gc::DijkstraScratch sc;
        sc.init(n);
        std::vector<double> buf(n);
        for (size_t i = 0; i < cnt; ++i) {
            bool ok = false;
            try {
                ok = gd->shortest_paths({srcs[i]}, buf.data(), sc);
            } catch (const std::exception &e) {
                translate_exception(e);
                Py_DECREF(result);
                return nullptr;
            }
            if (!ok) {
                Py_DECREF(result);
                PyErr_SetString(PyExc_ValueError, kNegativeCycleMsg);
                return nullptr;
            }
            PyObject *lst = doubles_to_list(buf.data(), n);
            if (lst == nullptr) {
                Py_DECREF(result);
                return nullptr;
            }
            PyList_SET_ITEM(result, static_cast<Py_ssize_t>(i), lst);
        }
        return result;
    }

    Py_BEGIN_ALLOW_THREADS
    for (auto &t : pool) t.join();
    Py_END_ALLOW_THREADS

    if (fail.load() != 0) {
        Py_DECREF(result);
        if (fail.load() == 2) PyErr_NoMemory();
        else PyErr_SetString(PyExc_ValueError, kNegativeCycleMsg);
        return nullptr;
    }
    return result;
}

/* -- components ------------------------------------------------------- */

static PyObject *Graph_sccs(GraphObject *self, PyObject *) {
    return guarded_ptr([&]() -> PyObject * {
    gc::GraphData *gd = self->gd;
    gd->ensure_scc();
    PyObject *out = PyList_New(static_cast<Py_ssize_t>(gd->ncomp));
    if (out == nullptr) return nullptr;
    for (uint32_t c = 0; c < gd->ncomp; ++c) {
        const uint32_t lo = gd->scc_start[c];
        const uint32_t hi = gd->scc_start[c + 1];
        PyObject *lst = PyList_New(static_cast<Py_ssize_t>(hi - lo));
        if (lst == nullptr) {
            Py_DECREF(out);
            return nullptr;
        }
        for (uint32_t i = lo; i < hi; ++i) {
            PyObject *x = PyLong_FromUnsignedLong(gd->scc_members[i]);
            if (x == nullptr) {
                Py_DECREF(lst);
                Py_DECREF(out);
                return nullptr;
            }
            PyList_SET_ITEM(lst, static_cast<Py_ssize_t>(i - lo), x);
        }
        PyList_SET_ITEM(out, static_cast<Py_ssize_t>(c), lst);
    }
    return out;
    });
}

/* -- critical path ---------------------------------------------------- */

static PyObject *Graph_critical_path(GraphObject *self, PyObject *) {
    return guarded_ptr([&]() -> PyObject * {
    gc::GraphData *gd = self->gd;
    if (!gd->acyclic) {
        PyErr_SetString(PyExc_ValueError, "critical path requires an acyclic graph");
        return nullptr;
    }
    uint32_t sink = gc::kNil;
    const double best = gd->critical_path(gd->cp_dist, gd->cp_pred, sink);
    if (sink == gc::kNil) {
        PyObject *empty = PyList_New(0);
        if (empty == nullptr) return nullptr;
        return Py_BuildValue("(dO)", 0.0, empty);
    }
    std::vector<uint32_t> rev;
    uint32_t cur = sink;
    while (cur != gc::kNil) {
        rev.push_back(cur);
        cur = gd->cp_pred[cur];
    }
    PyObject *path = PyList_New(static_cast<Py_ssize_t>(rev.size()));
    if (path == nullptr) return nullptr;
    Py_ssize_t pos = 0;
    for (auto it = rev.rbegin(); it != rev.rend(); ++it, ++pos) {
        PyObject *x = PyLong_FromUnsignedLong(*it);
        if (x == nullptr) {
            Py_DECREF(path);
            return nullptr;
        }
        PyList_SET_ITEM(path, pos, x);
    }
    return Py_BuildValue("(dO)", best, path);
    });
}

/* -- type ------------------------------------------------------------- */

static PyGetSetDef Graph_getset[] = {
    {"n", reinterpret_cast<getter>(Graph_get_n), nullptr, "number of vertices", nullptr},
    {"m", reinterpret_cast<getter>(Graph_get_m), nullptr, "number of edge records", nullptr},
    {"num_nodes", reinterpret_cast<getter>(Graph_get_n), nullptr, "alias of n", nullptr},
    {"num_edges", reinterpret_cast<getter>(Graph_get_m), nullptr, "alias of m", nullptr},
    {"has_negative_weights", reinterpret_cast<getter>(Graph_get_has_neg), nullptr,
     "any edge weight < 0", nullptr},
    {"min_weight", reinterpret_cast<getter>(Graph_get_min_weight), nullptr,
     "smallest edge weight (+inf when m == 0)", nullptr},
    {nullptr, nullptr, nullptr, nullptr, nullptr},
};

static PyMethodDef Graph_methods[] = {
    {"shortest_paths", reinterpret_cast<PyCFunction>(reinterpret_cast<void *>(Graph_shortest_paths_kw)),
     METH_VARARGS | METH_KEYWORDS,
     "shortest_paths(sources) -> list[float]; super-source distances"},
    {"single_source_shortest_paths", reinterpret_cast<PyCFunction>(Graph_shortest_paths),
     METH_O, "single_source_shortest_paths(source) -> list[float]"},
    {"batch_shortest_paths", reinterpret_cast<PyCFunction>(Graph_batch_shortest_paths),
     METH_O, "batch_shortest_paths(sources) -> list[list[float]]"},
    {"sccs", reinterpret_cast<PyCFunction>(Graph_sccs), METH_NOARGS,
     "sccs() -> list[list[int]]; canonical components"},
    {"critical_path", reinterpret_cast<PyCFunction>(Graph_critical_path), METH_NOARGS,
     "critical_path() -> (length, path)"},
    {"is_dag", reinterpret_cast<PyCFunction>(Graph_is_dag), METH_NOARGS, "is_dag() -> bool"},
    {"scc_count", reinterpret_cast<PyCFunction>(Graph_scc_count), METH_NOARGS,
     "scc_count() -> int"},
    {nullptr, nullptr, 0, nullptr},
};

static PyTypeObject GraphType = {
    PyVarObject_HEAD_INIT(nullptr, 0)
    /*tp_name*/ "graphcore._graphcore.Graph",
    /*tp_basicsize*/ sizeof(GraphObject),
    /*tp_itemsize*/ 0,
    /*tp_dealloc*/ reinterpret_cast<destructor>(Graph_dealloc_),
    /*tp_vectorcall_offset*/ 0,
    /*tp_getattr*/ nullptr,
    /*tp_setattr*/ nullptr,
    /*tp_as_async*/ nullptr,
    /*tp_repr*/ nullptr,
    /*tp_as_number*/ nullptr,
    /*tp_as_sequence*/ nullptr,
    /*tp_as_mapping*/ nullptr,
    /*tp_hash*/ nullptr,
    /*tp_call*/ nullptr,
    /*tp_str*/ nullptr,
    /*tp_getattro*/ nullptr,
    /*tp_setattro*/ nullptr,
    /*tp_as_buffer*/ nullptr,
    /*tp_flags*/ Py_TPFLAGS_DEFAULT | Py_TPFLAGS_BASETYPE,
    /*tp_doc*/ "Native directed weighted graph analyser.",
    /*tp_traverse*/ nullptr,
    /*tp_clear*/ nullptr,
    /*tp_richcompare*/ nullptr,
    /*tp_weaklistoffset*/ 0,
    /*tp_iter*/ nullptr,
    /*tp_iternext*/ nullptr,
    /*tp_methods*/ Graph_methods,
    /*tp_members*/ nullptr,
    /*tp_getset*/ Graph_getset,
    /*tp_base*/ nullptr,
    /*tp_dict*/ nullptr,
    /*tp_descr_get*/ nullptr,
    /*tp_descr_set*/ nullptr,
    /*tp_dictoffset*/ 0,
    /*tp_init*/ reinterpret_cast<initproc>(Graph_init_),
    /*tp_alloc*/ nullptr,
    /*tp_new*/ Graph_new_,
};

/* Module-level bulk constructor: build(n, u, v, w) -> Graph.
 *
 * Accepts three parallel sequences instead of n-edge tuples, which avoids
 * creating one Python tuple per edge on the way in. This is the intended
 * loading path for 1M-edge graphs. */
static PyObject *build_arrays(PyObject *, PyObject *args) {
    return guarded_ptr([&]() -> PyObject * {
    PyObject *n_obj = nullptr;
    PyObject *u_obj = nullptr;
    PyObject *v_obj = nullptr;
    PyObject *w_obj = nullptr;
    if (!PyArg_ParseTuple(args, "OOOO:build", &n_obj, &u_obj, &v_obj, &w_obj)) return nullptr;
    long long n_ll = PyLong_AsLongLong(n_obj);
    if (n_ll == -1 && PyErr_Occurred()) {
        PyErr_Clear();
        PyErr_SetString(PyExc_TypeError, "n must be an integer");
        return nullptr;
    }
    if (n_ll < 0 || static_cast<unsigned long long>(n_ll) > 0xffffffffull) {
        PyErr_SetString(PyExc_ValueError, "n must be in [0, 2**32 - 1]");
        return nullptr;
    }
    const uint32_t n = static_cast<uint32_t>(n_ll);

    std::vector<uint32_t> us, vs;
    std::vector<double> ws;
    if (!parse_vertex_array(u_obj, n, "u", us)) return nullptr;
    if (!parse_vertex_array(v_obj, n, "v", vs)) return nullptr;
    if (!parse_weight_array(w_obj, ws)) return nullptr;
    const size_t m = us.size();
    if (vs.size() != m || ws.size() != m) {
        PyErr_SetString(PyExc_ValueError, "u, v and w must have the same length");
        return nullptr;
    }

    std::unique_ptr<gc::GraphData> gd(new gc::GraphData());
    gd->build(n, us.data(), vs.data(), ws.data(), m);
    GraphObject *self = reinterpret_cast<GraphObject *>(GraphType.tp_alloc(&GraphType, 0));
    if (self == nullptr) return nullptr;
    self->gd = gd.release();
    return reinterpret_cast<PyObject *>(self);
    });
}

/* -- module ----------------------------------------------------------- */

static PyMethodDef module_methods[] = {
    {"build", reinterpret_cast<PyCFunction>(build_arrays), METH_VARARGS,
     "build(n, u, v, w) -> Graph; bulk constructor from parallel sequences"},
    {nullptr, nullptr, 0, nullptr},
};

static struct PyModuleDef moduledef = {
    PyModuleDef_HEAD_INIT,
    "graphcore._graphcore",
    "Native core for graphcore (CSR storage, Dijkstra, Tarjan SCC, critical path).",
    -1,
    module_methods,
    nullptr, nullptr, nullptr, nullptr,
};

PyMODINIT_FUNC PyInit__graphcore(void) {
    if (PyType_Ready(&GraphType) < 0) return nullptr;
    PyObject *m = PyModule_Create(&moduledef);
    if (m == nullptr) return nullptr;
    Py_INCREF(&GraphType);
    if (PyModule_AddObject(m, "Graph", reinterpret_cast<PyObject *>(&GraphType)) < 0) {
        Py_DECREF(&GraphType);
        Py_DECREF(m);
        return nullptr;
    }
    PyObject *v = PyUnicode_FromString("1.0.0");
    if (v != nullptr) PyModule_AddObject(m, "__version__", v);
    return m;
}
