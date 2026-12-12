// Package coldhttp 把 coldstore 暴露为本地 HTTP 服务，供称台/仓内终端与查询客户端调用。
//
// 仅监听本机回环地址；写接口内部全部走 Store 的幂等提交，因此客户端在
// “写完未回单”后直接重试同一个请求即可，不会产生重复重量。
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net/http"
	"strconv"

	"coldstore/coldstore"
)

func main() {
	var (
		dbPath = flag.String("db", "cold.db", "数据库文件路径")
		addr   = flag.String("addr", "127.0.0.1:8637", "监听地址（默认仅本机）")
	)
	flag.Parse()

	store, err := coldstore.Open(*dbPath)
	if err != nil {
		log.Fatalf("打开库失败: %v", err)
	}
	defer store.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("/apply", handleApply(store))
	mux.HandleFunc("/receipt", handleReceipt(store))
	mux.HandleFunc("/box", handleBox(store))
	mux.HandleFunc("/weight", handleWeight(store))
	mux.HandleFunc("/boxes", handleList(store))
	mux.HandleFunc("/anchor", handleAnchor(store))
	mux.HandleFunc("/reclaim", handleReclaim(store))
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	log.Printf("coldstore 监听 %s，数据库 %s", *addr, *dbPath)
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatal(err)
	}
}

// applyReq 是 /apply 的请求体，字段与 coldstore.Request 对应。
type applyReq struct {
	StationID    string               `json:"station_id"`
	StationNo    string               `json:"station_no"`
	StationSeq   uint64               `json:"station_seq"`
	Op           string               `json:"op"` // checkin | move | settle
	BoxID        string               `json:"box_id,omitempty"`
	Location     string               `json:"location,omitempty"`
	WeightGrams  int64                `json:"weight_grams,omitempty"`
	Items        []coldstore.MoveItem `json:"items,omitempty"`
	TimeUnixNano int64                `json:"time_unix_nano,omitempty"`
}

var opMap = map[string]coldstore.Op{
	"checkin": coldstore.OpCheckIn,
	"move":    coldstore.OpMove,
	"settle":  coldstore.OpSettle,
}

func handleApply(store *coldstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var in applyReq
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		op, ok := opMap[in.Op]
		if !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未知 op: " + in.Op})
			return
		}
		req := &coldstore.Request{
			StationID: in.StationID, StationNo: in.StationNo, StationSeq: in.StationSeq,
			Op: op, BoxID: in.BoxID, Location: in.Location, WeightGrams: in.WeightGrams,
			Items: in.Items, TimeUnixNano: in.TimeUnixNano,
		}
		rc, err := store.Apply(req)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, rc)
	}
}

func handleReceipt(store *coldstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		withSnapshot(store, r, w, func(sn *coldstore.Snapshot) {
			seq, _ := strconv.ParseUint(r.URL.Query().Get("station_seq"), 10, 64)
			rc, err := sn.Receipt(r.URL.Query().Get("station_id"), seq)
			if err != nil {
				writeErr(w, err)
				return
			}
			writeJSON(w, http.StatusOK, rc)
		})
	}
}

func handleBox(store *coldstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		withSnapshot(store, r, w, func(sn *coldstore.Snapshot) {
			at, _ := strconv.ParseUint(r.URL.Query().Get("at"), 10, 64)
			box, err := sn.BoxAt(r.URL.Query().Get("box_id"), at)
			if err != nil {
				writeErr(w, err)
				return
			}
			writeJSON(w, http.StatusOK, box)
		})
	}
}

func handleWeight(store *coldstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		withSnapshot(store, r, w, func(sn *coldstore.Snapshot) {
			at, _ := strconv.ParseUint(r.URL.Query().Get("at"), 10, 64)
			total, err := sn.TotalWeightAt(at)
			if err != nil {
				writeErr(w, err)
				return
			}
			resp := map[string]any{"at_seq": sn.Seq(), "total_grams": total}
			if loc := r.URL.Query().Get("location"); loc != "" {
				lw, err := sn.LocationWeightAt(loc, at)
				if err != nil {
					writeErr(w, err)
					return
				}
				resp["location"] = loc
				resp["location_grams"] = lw
			}
			writeJSON(w, http.StatusOK, resp)
		})
	}
}

func handleList(store *coldstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		withSnapshot(store, r, w, func(sn *coldstore.Snapshot) {
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			page, err := sn.ListBoxes(r.URL.Query().Get("cursor"), limit)
			if err != nil {
				writeErr(w, err)
				return
			}
			writeJSON(w, http.StatusOK, page)
		})
	}
}

func handleAnchor(store *coldstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("name")
		seq, _ := strconv.ParseUint(r.URL.Query().Get("seq"), 10, 64)
		if r.Method == http.MethodPost {
			if err := store.Protect(name, seq); err != nil {
				writeErr(w, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]string{"protected": name})
			return
		}
		if r.Method == http.MethodDelete {
			if err := store.Unprotect(name); err != nil {
				writeErr(w, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]string{"unprotected": name})
			return
		}
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func handleReclaim(store *coldstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		cutoff, _ := strconv.ParseUint(r.URL.Query().Get("cutoff"), 10, 64)
		wm, err := store.Reclaim(cutoff)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]uint64{"watermark": wm})
	}
}

// withSnapshot 按 at 参数打开历史或最新快照，执行后确保关闭（避免长事务阻塞写）。
func withSnapshot(store *coldstore.Store, r *http.Request, w http.ResponseWriter, fn func(*coldstore.Snapshot)) {
	at, _ := strconv.ParseUint(r.URL.Query().Get("at"), 10, 64)
	var sn *coldstore.Snapshot
	var err error
	if at != 0 {
		sn, err = store.ViewAt(at)
	} else {
		sn, err = store.Head()
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	defer sn.Close()
	fn(sn)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// writeErr 把库级错误映射成合适的 HTTP 状态码。
func writeErr(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, coldstore.ErrNotFound):
		status = http.StatusNotFound
	case errors.Is(err, coldstore.ErrInvalidRequest):
		status = http.StatusBadRequest
	case errors.Is(err, coldstore.ErrConflict), errors.Is(err, coldstore.ErrFingerprintMismatch):
		status = http.StatusConflict
	case errors.Is(err, coldstore.ErrSnapshotReclaimed):
		status = http.StatusGone
	case errors.Is(err, coldstore.ErrLocked):
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, map[string]string{"error": err.Error()})
}
