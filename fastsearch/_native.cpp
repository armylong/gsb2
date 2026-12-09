// _native.cpp - CPython binding for the fastsearch native engine.
//
// Depends only on the CPython C API and the C++17 standard library.
// Public object: fastsearch._native.Engine with methods
//   add_doc(docid, tokens)  / freeze() / reset()
//   search(query, k) -> [(docid, score), ...]
//   doc_count / term_count / index_bytes() / is_frozen()

#define PY_SSIZE_T_CLEAN
#include <Python.h>

#include <new>
#include <cstring>
#include <string>
#include <vector>

#include "fastsearch_engine.hpp"

namespace fs = fastsearch;

namespace {

struct NativeEngineObject {
    PyObject_HEAD
    fs::Engine* engine;
};

// ------------------------------------------------------------- query parsing
// Convert a nested tuple/list Python query tree into native QueryNode.
// Throws std::runtime_error on malformed input; the caller maps it to a
// Python ValueError.
void parse_query(PyObject* obj, fs::QueryNode& node) {
    PyObject* fast = PySequence_Fast(obj,
        "query node must be a tuple or list");
    if (fast == nullptr) {
        throw std::runtime_error(
            "query node must be a tuple or list");
    }
    Py_ssize_t size = PySequence_Fast_GET_SIZE(fast);
    if (size == 0) {
        Py_DECREF(fast);
        throw std::runtime_error("query node must not be empty");
    }
    PyObject** items = PySequence_Fast_ITEMS(fast);
    if (!PyUnicode_Check(items[0])) {
        Py_DECREF(fast);
        throw std::runtime_error(
            "first element of a query node must be a kind string");
    }
    const char* kind = PyUnicode_AsUTF8(items[0]);
    if (kind == nullptr) {
        Py_DECREF(fast);
        throw std::runtime_error("invalid query kind string");
    }

    if (std::strcmp(kind, "term") == 0) {
        if (size != 2) {
            Py_DECREF(fast);
            throw std::runtime_error("term node takes exactly 1 argument");
        }
        if (!PyUnicode_Check(items[1])) {
            Py_DECREF(fast);
            throw std::runtime_error("term argument must be a string");
        }
        node.kind = fs::NodeKind::TERM;
        const char* text = PyUnicode_AsUTF8(items[1]);
        if (text == nullptr) {
            Py_DECREF(fast);
            throw std::runtime_error("invalid term string");
        }
        node.words.emplace_back(text);
    } else if (std::strcmp(kind, "phrase") == 0) {
        if (size < 2) {
            Py_DECREF(fast);
            throw std::runtime_error(
                "phrase node needs at least one word");
        }
        node.kind = fs::NodeKind::PHRASE;
        node.words.reserve(size - 1);
        for (Py_ssize_t i = 1; i < size; ++i) {
            if (!PyUnicode_Check(items[i])) {
                Py_DECREF(fast);
                throw std::runtime_error(
                    "phrase words must be strings");
            }
            const char* text = PyUnicode_AsUTF8(items[i]);
            if (text == nullptr) {
                Py_DECREF(fast);
                throw std::runtime_error("invalid phrase word");
            }
            node.words.emplace_back(text);
        }
    } else if (std::strcmp(kind, "and") == 0 ||
               std::strcmp(kind, "or") == 0) {
        if (size < 2) {
            Py_DECREF(fast);
            throw std::runtime_error(
                "and/or node needs at least one child");
        }
        node.kind = (std::strcmp(kind, "and") == 0)
                        ? fs::NodeKind::AND
                        : fs::NodeKind::OR;
        node.children.resize(size - 1);
        for (Py_ssize_t i = 1; i < size; ++i) {
            parse_query(items[i], node.children[i - 1]);
        }
    } else if (std::strcmp(kind, "not") == 0) {
        if (size != 2) {
            Py_DECREF(fast);
            throw std::runtime_error("not node takes exactly one child");
        }
        node.kind = fs::NodeKind::NOT;
        node.children.resize(1);
        parse_query(items[1], node.children[0]);
    } else {
        Py_DECREF(fast);
        throw std::runtime_error(
            std::string("unknown query kind: ") + kind);
    }
    Py_DECREF(fast);
}

// --------------------------------------------------------------- new / dealloc
PyObject* NativeEngine_new(PyTypeObject* type, PyObject*, PyObject*) {
    auto* self = PyObject_New(NativeEngineObject, type);
    if (self == nullptr) return nullptr;
    try {
        self->engine = new fs::Engine();
    } catch (const std::bad_alloc&) {
        PyObject_Del(self);
        PyErr_NoMemory();
        return nullptr;
    }
    return reinterpret_cast<PyObject*>(self);
}

void NativeEngine_dealloc(NativeEngineObject* self) {
    delete self->engine;
    PyObject_Del(self);
}

int NativeEngine_init(NativeEngineObject* self, PyObject* args,
                      PyObject* kwargs) {
    static const char* kwlist[] = {"k1", "b", nullptr};
    double k1 = fs::DEFAULT_K1;
    double b = fs::DEFAULT_B;
    if (!PyArg_ParseTupleAndKeywords(args, kwargs, "|dd",
                                     const_cast<char**>(kwlist),
                                     &k1, &b)) {
        return -1;
    }
    delete self->engine;
    try {
        self->engine = new fs::Engine(k1, b);
    } catch (const std::bad_alloc&) {
        PyErr_NoMemory();
        return -1;
    }
    return 0;
}

// ------------------------------------------------------------------- add_doc
PyObject* NativeEngine_add_doc(NativeEngineObject* self, PyObject* args) {
    unsigned long long docid;
    PyObject* tokens_obj;
    if (!PyArg_ParseTuple(args, "KO!", &docid, &PyList_Type, &tokens_obj)) {
        return nullptr;
    }
    if (docid > std::numeric_limits<uint32_t>::max() ||
        docid > static_cast<unsigned long long>(
                    std::numeric_limits<Py_ssize_t>::max())) {
        PyErr_SetString(PyExc_OverflowError, "docid out of range");
        return nullptr;
    }
    Py_ssize_t n = PyList_GET_SIZE(tokens_obj);
    std::vector<std::string> tokens;
    tokens.reserve(static_cast<size_t>(n));
    for (Py_ssize_t i = 0; i < n; ++i) {
        PyObject* item = PyList_GET_ITEM(tokens_obj, i);
        if (!PyUnicode_Check(item)) {
            PyErr_SetString(PyExc_TypeError,
                            "tokens must be a list of str");
            return nullptr;
        }
        const char* text = PyUnicode_AsUTF8(item);
        if (text == nullptr) return nullptr;
        tokens.emplace_back(text);
    }
    try {
        self->engine->add_doc(static_cast<uint32_t>(docid), tokens);
    } catch (const std::invalid_argument& e) {
        PyErr_SetString(PyExc_ValueError, e.what());
        return nullptr;
    } catch (const std::length_error& e) {
        PyErr_SetString(PyExc_OverflowError, e.what());
        return nullptr;
    } catch (const std::bad_alloc&) {
        PyErr_NoMemory();
        return nullptr;
    }
    Py_RETURN_NONE;
}

// --------------------------------------------------------------------- freeze
PyObject* NativeEngine_freeze(NativeEngineObject* self, PyObject*) {
    try {
        self->engine->freeze();
    } catch (const std::length_error& e) {
        PyErr_SetString(PyExc_OverflowError, e.what());
        return nullptr;
    } catch (const std::bad_alloc&) {
        PyErr_NoMemory();
        return nullptr;
    }
    Py_RETURN_NONE;
}

// ---------------------------------------------------------------------- reset
PyObject* NativeEngine_reset(NativeEngineObject* self, PyObject*) {
    self->engine->reset();
    Py_RETURN_NONE;
}

// --------------------------------------------------------------------- search
PyObject* NativeEngine_search(NativeEngineObject* self, PyObject* args) {
    PyObject* query_obj;
    unsigned long long k = 10;
    if (!PyArg_ParseTuple(args, "O|K", &query_obj, &k)) {
        return nullptr;
    }
    if (k > std::numeric_limits<uint32_t>::max()) {
        PyErr_SetString(PyExc_OverflowError, "k out of range");
        return nullptr;
    }

    fs::QueryNode root;
    try {
        parse_query(query_obj, root);
    } catch (const std::runtime_error& e) {
        PyErr_SetString(PyExc_ValueError, e.what());
        return nullptr;
    } catch (const std::bad_alloc&) {
        PyErr_NoMemory();
        return nullptr;
    }

    std::vector<fs::Engine::Hit> hits;
    try {
        hits = self->engine->search(
            root, static_cast<uint32_t>(k));
    } catch (const std::bad_alloc&) {
        PyErr_NoMemory();
        return nullptr;
    }

    PyObject* result = PyList_New(static_cast<Py_ssize_t>(hits.size()));
    if (result == nullptr) return nullptr;
    for (Py_ssize_t i = 0; i < static_cast<Py_ssize_t>(hits.size()); ++i) {
        PyObject* tuple = PyTuple_New(2);
        if (tuple == nullptr) {
            Py_DECREF(result);
            return nullptr;
        }
        PyObject* id = PyLong_FromUnsignedLongLong(hits[i].docid);
        PyObject* score = PyFloat_FromDouble(hits[i].score);
        if (id == nullptr || score == nullptr) {
            Py_XDECREF(id);
            Py_XDECREF(score);
            Py_DECREF(tuple);
            Py_DECREF(result);
            return nullptr;
        }
        PyTuple_SET_ITEM(tuple, 0, id);
        PyTuple_SET_ITEM(tuple, 1, score);
        PyObject* t = tuple;
        PyList_SET_ITEM(result, i, t);
    }
    return result;
}

// ------------------------------------------------------------------ accessors
PyObject* NativeEngine_doc_count(NativeEngineObject* self, void*) {
    return PyLong_FromUnsignedLongLong(self->engine->doc_count());
}

PyObject* NativeEngine_term_count(NativeEngineObject* self, void*) {
    return PyLong_FromUnsignedLongLong(self->engine->term_count());
}

PyObject* NativeEngine_index_bytes(NativeEngineObject* self, PyObject*) {
    return PyLong_FromUnsignedLongLong(self->engine->index_bytes());
}

PyObject* NativeEngine_is_frozen(NativeEngineObject* self, void*) {
    if (self->engine->is_frozen()) Py_RETURN_TRUE;
    Py_RETURN_FALSE;
}

PyMethodDef NativeEngine_methods[] = {
    {"add_doc", reinterpret_cast<PyCFunction>(NativeEngine_add_doc),
     METH_VARARGS, "Add one document: add_doc(docid, [tokens])."},
    {"freeze", reinterpret_cast<PyCFunction>(NativeEngine_freeze),
     METH_NOARGS, "Finalise the compact index."},
    {"reset", reinterpret_cast<PyCFunction>(NativeEngine_reset),
     METH_NOARGS, "Drop all documents and index data."},
    {"search", reinterpret_cast<PyCFunction>(NativeEngine_search),
     METH_VARARGS, "search(query, k=10) -> [(docid, score), ...]"},
    {"index_bytes", reinterpret_cast<PyCFunction>(NativeEngine_index_bytes),
     METH_NOARGS, "Approximate resident index size in bytes."},
    {nullptr, nullptr, 0, nullptr},
};

PyGetSetDef NativeEngine_getset[] = {
    {const_cast<char*>("doc_count"),
     reinterpret_cast<getter>(NativeEngine_doc_count), nullptr,
     const_cast<char*>("Number of indexed documents."), nullptr},
    {const_cast<char*>("term_count"),
     reinterpret_cast<getter>(NativeEngine_term_count), nullptr,
     const_cast<char*>("Number of distinct indexed terms."), nullptr},
    {const_cast<char*>("is_frozen"),
     reinterpret_cast<getter>(NativeEngine_is_frozen), nullptr,
     const_cast<char*>("Whether the compact index has been built."),
     nullptr},
    {nullptr, nullptr, nullptr, nullptr, nullptr},
};

// The PyVarObject_HEAD_INIT macro expands to positional initialisers that are
// combined with C++ designated initialisers below, a deliberate, supported
// pattern in CPython extensions. Silence only that specific stylistic warning.
#if defined(__clang__)
#pragma clang diagnostic ignored "-Wc99-designator"
#endif

PyTypeObject NativeEngineType = {
    PyVarObject_HEAD_INIT(nullptr, 0)
    .tp_name = "_native.Engine",
    .tp_basicsize = sizeof(NativeEngineObject),
    .tp_itemsize = 0,
    .tp_dealloc = reinterpret_cast<destructor>(NativeEngine_dealloc),
    .tp_getattr = nullptr,
    .tp_setattr = nullptr,
    .tp_repr = nullptr,
    .tp_flags = Py_TPFLAGS_DEFAULT,
    .tp_doc = "Native boolean/phrase/BM25 retrieval engine.",
    .tp_methods = NativeEngine_methods,
    .tp_getset = NativeEngine_getset,
    .tp_init = reinterpret_cast<initproc>(NativeEngine_init),
    .tp_new = NativeEngine_new,
};

PyModuleDef native_module = {
    PyModuleDef_HEAD_INIT,
    "_native",
    "Fast native retrieval engine.",
    -1,
    nullptr,
    nullptr,
    nullptr,
    nullptr,
    nullptr,
};

}  // namespace

PyMODINIT_FUNC PyInit__native(void) {
    if (PyType_Ready(&NativeEngineType) < 0) return nullptr;
    PyObject* module = PyModule_Create(&native_module);
    if (module == nullptr) return nullptr;
    Py_INCREF(&NativeEngineType);
    if (PyModule_AddObject(module, "Engine",
                           reinterpret_cast<PyObject*>(&NativeEngineType)) < 0) {
        Py_DECREF(&NativeEngineType);
        Py_DECREF(module);
        return nullptr;
    }
    PyObject* k1_obj = PyFloat_FromDouble(fs::DEFAULT_K1);
    PyObject* b_obj = PyFloat_FromDouble(fs::DEFAULT_B);
    if (k1_obj == nullptr || b_obj == nullptr) {
        Py_XDECREF(k1_obj);
        Py_XDECREF(b_obj);
        Py_DECREF(module);
        return nullptr;
    }
    PyModule_AddObject(module, "BM25_K1", k1_obj);
    PyModule_AddObject(module, "BM25_B", b_obj);
    return module;
}
