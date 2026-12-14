package main

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// lockedBuffer is a bytes.Buffer safe for the server's goroutines to write to.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func env(vars map[string]string) func(string) string {
	return func(k string) string { return vars[k] }
}

func TestRunServesUntilCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stdoutR, stdoutW := io.Pipe()
	var stderr lockedBuffer
	done := make(chan error, 1)
	go func() {
		done <- run(ctx, env(map[string]string{"PORT": "0"}), stdoutW, &stderr)
		stdoutW.Close()
	}()

	line, err := bufio.NewReader(stdoutR).ReadString('\n')
	if err != nil {
		t.Fatalf("reading the listening line: %v (stderr: %s)", err, stderr.String())
	}
	m := regexp.MustCompile(`^shipping listening on (http://127\.0\.0\.1:(\d+))\n$`).FindStringSubmatch(line)
	if m == nil {
		t.Fatalf("stdout line %q does not announce the address", line)
	}
	base := m[1]
	if port, _ := strconv.Atoi(m[2]); port == 0 {
		t.Fatalf("listening on port 0")
	}
	go io.Copy(io.Discard, stdoutR) // nothing else should come, but never block the server

	resp, err := http.Get(base + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "ok" {
		t.Errorf("GET /healthz = %d %q", resp.StatusCode, body)
	}

	resp, err = http.Post(base+"/estimate", "application/json",
		strings.NewReader(`{"destination": "JP", "date": "2026-12-14", "items": [{"sku": "bk-045", "weightGrams": 2097, "qty": 1}]}`))
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"currency":"JPY"`) {
		t.Errorf("POST /estimate = %d %s", resp.StatusCode, body)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("run did not return after the context was canceled")
	}
	logs := stderr.String()
	for _, want := range []string{"path=/healthz status=200", "path=/estimate status=200", "shutting down"} {
		if !strings.Contains(logs, want) {
			t.Errorf("stderr does not contain %q:\n%s", want, logs)
		}
	}
}

func TestRunRejectsBadPorts(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	busyPort := strconv.Itoa(busy.Addr().(*net.TCPAddr).Port)

	tests := []struct {
		port string
		want string
	}{
		{"http", `PORT "http" is not a port number (0-65535)`},
		{"-1", `PORT "-1" is not a port number (0-65535)`},
		{"65536", `PORT "65536" is not a port number (0-65535)`},
		{busyPort, "address already in use"},
	}
	for _, tt := range tests {
		t.Run(tt.port, func(t *testing.T) {
			var stdout, stderr lockedBuffer
			err := run(context.Background(), env(map[string]string{"PORT": tt.port}), &stdout, &stderr)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("run(PORT=%s) = %v, want an error containing %q", tt.port, err, tt.want)
			}
			if stdout.String() != "" {
				t.Errorf("stdout = %q, want nothing", stdout.String())
			}
		})
	}
}
