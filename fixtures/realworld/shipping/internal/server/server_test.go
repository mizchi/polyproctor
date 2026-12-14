package server

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"bookshop/shipping/internal/estimate"
	"bookshop/shipping/internal/ratelimit"
)

// serve sends one request to the handler from the given client address.
func serve(h http.Handler, method, path, body, remoteAddr string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if remoteAddr != "" {
		req.RemoteAddr = remoteAddr
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// errorMessage returns the "error" of a JSON error response, failing the test if the response
// is not one.
func errorMessage(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("error body %q is not JSON: %v", rec.Body.String(), err)
	}
	msg, ok := body["error"].(string)
	if !ok || len(body) != 1 {
		t.Fatalf(`error body = %s, want {"error": "..."}`, rec.Body.String())
	}
	return msg
}

const contractRequest = `{ "destination": "US-CA", "date": "2026-12-14", "items": [{ "sku": "bk-001", "weightGrams": 450, "qty": 2 }] }`

func TestHealthz(t *testing.T) {
	h := New(Config{})
	rec := serve(h, http.MethodGet, "/healthz", "", "")
	if rec.Code != http.StatusOK || rec.Body.String() != "ok" {
		t.Errorf("GET /healthz = %d %q, want 200 \"ok\"", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Errorf("Content-Type = %q, want text/plain", ct)
	}
	if rec := serve(h, http.MethodHead, "/healthz", "", ""); rec.Code != http.StatusOK {
		t.Errorf("HEAD /healthz = %d, want 200", rec.Code)
	}
}

func TestRouting(t *testing.T) {
	tests := []struct {
		method, path string
		status       int
		allow        string
	}{
		{http.MethodGet, "/estimate", http.StatusMethodNotAllowed, "POST"},
		{http.MethodPut, "/estimate", http.StatusMethodNotAllowed, "POST"},
		{http.MethodPost, "/healthz", http.StatusMethodNotAllowed, "GET, HEAD"},
		{http.MethodDelete, "/healthz", http.StatusMethodNotAllowed, "GET, HEAD"},
		{http.MethodGet, "/", http.StatusNotFound, ""},
		{http.MethodPost, "/estimate/", http.StatusNotFound, ""},
		{http.MethodGet, "/api/estimate", http.StatusNotFound, ""},
	}
	h := New(Config{})
	for _, tt := range tests {
		t.Run(tt.method+" "+tt.path, func(t *testing.T) {
			rec := serve(h, tt.method, tt.path, contractRequest, "")
			if rec.Code != tt.status {
				t.Fatalf("status = %d, want %d", rec.Code, tt.status)
			}
			if got := rec.Header().Get("Allow"); got != tt.allow {
				t.Errorf("Allow = %q, want %q", got, tt.allow)
			}
			if msg := errorMessage(t, rec); msg == "" {
				t.Error("empty error message")
			}
		})
	}
}

// The example of contracts/README.md, byte for byte (after compacting the JSON).
func TestEstimateContractExample(t *testing.T) {
	const want = `{
  "destination": "US-CA",
  "currency": "USD",
  "boxes": 1,
  "weightGrams": 1100,
  "options": [
    { "service": "standard", "carrier": "PostNet", "costCents": 599, "businessDays": 4, "etaDate": "2026-12-18" },
    { "service": "express", "carrier": "SwiftAir", "costCents": 1499, "businessDays": 1, "etaDate": "2026-12-15" }
  ]
}`
	rec := serve(New(Config{}), http.MethodPost, "/estimate", contractRequest, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, []byte(want)); err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSuffix(rec.Body.String(), "\n"); got != compact.String() {
		t.Errorf("body =\n%s\nwant\n%s", got, compact.String())
	}
}

func TestEstimateRejectsInvalidRequests(t *testing.T) {
	tests := []struct {
		name string
		body string
		want string
	}{
		{"empty body", ``, "request body is empty"},
		{"truncated JSON", `{"destination": "US-CA"`, "request body is not valid JSON: unexpected end of input"},
		{"not JSON", `destination=US-CA`, "request body is not valid JSON: invalid character 'd' looking for beginning of value (at byte 1)"},
		{"two objects", contractRequest + ` {}`, "request body must contain a single JSON object"},
		{"trailing garbage", contractRequest + `}`, fmt.Sprintf("request body is not valid JSON: invalid character '}' looking for beginning of value (at byte %d)", len(contractRequest)+1)},
		{"array", `[` + contractRequest + `]`, "request body must be a JSON object"},
		{"destination not a string", `{"destination": 1, "date": "2026-12-14"}`, "destination: expected a string, got number"},
		{"items not an array", `{"destination": "US-CA", "date": "2026-12-14", "items": {}}`, "items: expected an array, got object"},
		{"item not an object", `{"destination": "US-CA", "date": "2026-12-14", "items": ["bk-001"]}`, "items: expected an object, got string"},
		{"fractional weight", `{"destination": "US-CA", "date": "2026-12-14", "items": [{"sku": "bk-001", "weightGrams": 450.5, "qty": 1}]}`,
			"items.weightGrams: expected an integer, got number 450.5"},
		{"quantity as a string", `{"destination": "US-CA", "date": "2026-12-14", "items": [{"sku": "bk-001", "weightGrams": 450, "qty": "2"}]}`,
			"items.qty: expected an integer, got string"},
		{"no date", `{"destination": "US-CA", "items": [{"sku": "bk-001", "weightGrams": 450, "qty": 2}]}`, "date is required"},
		{"date with a time", `{"destination": "US-CA", "date": "2026-12-14T10:00:00Z", "items": [{"sku": "bk-001", "weightGrams": 450, "qty": 2}]}`,
			`date "2026-12-14T10:00:00Z" is not a valid YYYY-MM-DD date`},
		{"no such day", `{"destination": "US-CA", "date": "2026-02-30", "items": [{"sku": "bk-001", "weightGrams": 450, "qty": 2}]}`,
			`date "2026-02-30" is not a valid YYYY-MM-DD date`},
		// The checks of package estimate come through as they are.
		{"unknown destination", `{"destination": "Mars", "date": "2026-12-14", "items": [{"sku": "bk-001", "weightGrams": 450, "qty": 2}]}`,
			`unknown destination "Mars"`},
		{"no items", `{"destination": "US-CA", "date": "2026-12-14", "items": []}`, "items must not be empty"},
		{"too heavy", `{"destination": "US-CA", "date": "2026-12-14", "items": [{"sku": "globe", "weightGrams": 15000, "qty": 1}]}`,
			`sku "globe" weighs 15000 g, more than a box holds (10000 g)`},
	}
	h := New(Config{})
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := serve(h, http.MethodPost, "/estimate", tt.body, "")
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (body %s)", rec.Code, rec.Body.String())
			}
			if msg := errorMessage(t, rec); msg != tt.want {
				t.Errorf("error = %q, want %q", msg, tt.want)
			}
		})
	}
}

func TestEstimateRejectsLargeBodies(t *testing.T) {
	// A valid request padded with white space to just over 1 MiB.
	body := contractRequest + strings.Repeat(" ", maxBodyBytes)
	rec := serve(New(Config{}), http.MethodPost, "/estimate", body, "")
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want 413", rec.Code)
	}
	if msg := errorMessage(t, rec); msg != "request body is larger than 1048576 bytes" {
		t.Errorf("error = %q", msg)
	}
}

func TestEstimateIsRateLimitedPerClient(t *testing.T) {
	now := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	limiter, err := ratelimit.New(ratelimit.Config{Rate: 0.5, Burst: 2, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	h := New(Config{Limiter: limiter})
	post := func(addr string) *httptest.ResponseRecorder {
		return serve(h, http.MethodPost, "/estimate", contractRequest, addr)
	}

	for i := range 2 {
		if rec := post("192.0.2.1:40000"); rec.Code != http.StatusOK {
			t.Fatalf("request %d: status %d, want 200", i+1, rec.Code)
		}
	}
	// Another connection from the same address shares the bucket.
	rec := post("192.0.2.1:40001")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("3rd request: status %d, want 429", rec.Code)
	}
	if got := rec.Header().Get("Retry-After"); got != "2" {
		t.Errorf("Retry-After = %q, want \"2\" (one token at 0.5/s)", got)
	}
	if msg := errorMessage(t, rec); msg != "rate limit exceeded" {
		t.Errorf("error = %q", msg)
	}

	if rec := post("[2001:db8::7]:40000"); rec.Code != http.StatusOK {
		t.Errorf("another client: status %d, want 200", rec.Code)
	}
	if rec := serve(h, http.MethodGet, "/healthz", "", "192.0.2.1:40002"); rec.Code != http.StatusOK {
		t.Errorf("health check of a limited client: status %d, want 200", rec.Code)
	}

	now = now.Add(2 * time.Second)
	if rec := post("192.0.2.1:40003"); rec.Code != http.StatusOK {
		t.Errorf("after 2s: status %d, want 200", rec.Code)
	}
}

func TestInternalErrorsAreLoggedNotShown(t *testing.T) {
	var logs bytes.Buffer
	h := New(Config{
		Estimate: func(estimate.Request) (estimate.Estimate, error) {
			return estimate.Estimate{}, errors.New("rates: no standard tariff for zone 6 in JPY")
		},
		Logger: slog.New(slog.NewTextHandler(&logs, nil)),
	})
	rec := serve(h, http.MethodPost, "/estimate", contractRequest, "")
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if msg := errorMessage(t, rec); msg != "internal error" {
		t.Errorf("error = %q, want \"internal error\"", msg)
	}
	if !strings.Contains(logs.String(), `level=ERROR msg="estimate failed" err="rates: no standard tariff for zone 6 in JPY" destination=US-CA`) {
		t.Errorf("log does not record the cause:\n%s", logs.String())
	}
}

func TestRequestsAreLogged(t *testing.T) {
	var logs bytes.Buffer
	h := New(Config{Logger: slog.New(slog.NewJSONHandler(&logs, nil))})
	ok := serve(h, http.MethodPost, "/estimate", contractRequest, "192.0.2.1:40000")
	bad := serve(h, http.MethodPost, "/estimate", `{}`, "192.0.2.2:40000")
	serve(h, http.MethodGet, "/healthz", "", "192.0.2.3:40000")

	type record struct {
		Level    string `json:"level"`
		Msg      string `json:"msg"`
		Method   string `json:"method"`
		Path     string `json:"path"`
		Status   int    `json:"status"`
		Bytes    int    `json:"bytes"`
		Duration *int64 `json:"duration"`
		Client   string `json:"client"`
	}
	var got []record
	sc := bufio.NewScanner(&logs)
	for sc.Scan() {
		var r record
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			t.Fatalf("log line %q: %v", sc.Text(), err)
		}
		if r.Duration == nil || *r.Duration < 0 {
			t.Errorf("record %+v has no duration", r)
		}
		r.Duration = nil
		got = append(got, r)
	}
	want := []record{
		{Level: "INFO", Msg: "request", Method: "POST", Path: "/estimate", Status: 200, Bytes: ok.Body.Len(), Client: "192.0.2.1"},
		{Level: "INFO", Msg: "request", Method: "POST", Path: "/estimate", Status: 400, Bytes: bad.Body.Len(), Client: "192.0.2.2"},
		{Level: "INFO", Msg: "request", Method: "GET", Path: "/healthz", Status: 200, Bytes: 2, Client: "192.0.2.3"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d records, want %d:\n%s", len(got), len(want), logs.String())
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("record %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

// Many clients over real HTTP connections at once, each answer checked against the estimator.
func TestEstimateServesConcurrentClients(t *testing.T) {
	srv := httptest.NewServer(New(Config{}))
	defer srv.Close()
	destinations := []string{"US-CA", "US-NY", "US-TX", "CA", "MX", "DE", "FR", "GB", "JP"}

	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for worker := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 60 {
				dest := destinations[(worker+i)%len(destinations)]
				qty := 1 + (worker*60+i)%40
				body := fmt.Sprintf(`{"destination": %q, "date": "2026-12-%02d", "items": [{"sku": "bk-005", "weightGrams": 1663, "qty": %d}, {"sku": "bk-011", "weightGrams": 304, "qty": 3}]}`, dest, 1+i%28, qty)
				if err := checkEstimate(srv.Client(), srv.URL, body); err != nil {
					errs <- fmt.Errorf("worker %d request %d: %w", worker, i, err)
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}

// checkEstimate posts body and compares the answer with what estimate.Compute returns for it.
func checkEstimate(client *http.Client, baseURL, body string) error {
	resp, err := client.Post(baseURL+"/estimate", "application/json", strings.NewReader(body))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	got, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("status %d: %s", resp.StatusCode, got)
	}

	var wire estimateRequest
	if err := json.Unmarshal([]byte(body), &wire); err != nil {
		return err
	}
	req, err := wire.toRequest()
	if err != nil {
		return err
	}
	est, err := estimate.Compute(req)
	if err != nil {
		return err
	}
	want, err := json.Marshal(toResponse(est))
	if err != nil {
		return err
	}
	if string(bytes.TrimSpace(got)) != string(want) {
		return fmt.Errorf("body %s, want %s", got, want)
	}
	return nil
}
