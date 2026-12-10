package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"weighbatch/internal/httpsrv"
	"weighbatch/internal/store"
)

func cmdServe(args []string) error {
	fs := newFlagSet("serve")
	dataDir, _ := commonFlags(fs)
	addr := fs.String("addr", "127.0.0.1:8080", "监听地址")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	srv := &http.Server{
		Addr:              *addr,
		Handler:           httpsrv.New(st).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	go func() {
		fmt.Printf("称量批次工作台已启动: http://%s  (数据目录 %s)\n", *addr, *dataDir)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			fmt.Fprintf(os.Stderr, "HTTP 服务错误: %v\n", err)
			os.Exit(1)
		}
	}()
	<-stop
	fmt.Println("\n收到退出信号, 正在关闭…")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return srv.Shutdown(ctx)
}
