// Command shipping runs the shipping service.
//
// It listens on 127.0.0.1 at the port in the PORT environment variable (unset or 0: any free
// port), prints "shipping listening on http://127.0.0.1:<port>" to stdout once it accepts
// connections, logs requests to stderr, and shuts down gracefully on SIGINT or SIGTERM.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"bookshop/shipping/internal/ratelimit"
	"bookshop/shipping/internal/server"
)

// Per-client limits on POST /estimate. The callers are the shop's own services, so the limit
// only guards against a runaway client.
const (
	ratePerSecond = 100
	rateBurst     = 200
)

// shutdownTimeout bounds how long in-flight requests may take after a signal.
const shutdownTimeout = 10 * time.Second

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Getenv, os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, "shipping:", err)
		os.Exit(1)
	}
}

// run serves until ctx is done, then shuts the server down.
func run(ctx context.Context, getenv func(string) string, stdout, stderr io.Writer) error {
	port, err := parsePort(getenv("PORT"))
	if err != nil {
		return err
	}
	limiter, err := ratelimit.New(ratelimit.Config{Rate: ratePerSecond, Burst: rateBurst})
	if err != nil {
		return err
	}
	logger := slog.New(slog.NewTextHandler(stderr, nil))
	srv := &http.Server{
		Handler:           server.New(server.Config{Limiter: limiter, Logger: logger}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       time.Minute,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}

	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "shipping listening on http://127.0.0.1:%d\n", ln.Addr().(*net.TCPAddr).Port)

	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	select {
	case err := <-served:
		return err
	case <-ctx.Done():
	}

	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("shutdown: %w", err)
	}
	if err := <-served; !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// parsePort parses the PORT variable: empty means 0, any free port.
func parsePort(s string) (int, error) {
	if s == "" {
		return 0, nil
	}
	port, err := strconv.Atoi(s)
	if err != nil || port < 0 || port > 65535 {
		return 0, fmt.Errorf("PORT %q is not a port number (0-65535)", s)
	}
	return port, nil
}
