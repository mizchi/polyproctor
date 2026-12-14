// Package server is the HTTP interface of the shipping service.
//
//	POST /estimate  a shipping estimate (JSON in, JSON out)
//	GET  /healthz   "ok" while the service is up
//
// Errors are JSON objects {"error": "..."}: 400 for a request the service cannot serve, 405 for a
// wrong method, 413 for a body over 1 MiB, 429 when the client is rate limited (with Retry-After),
// 500 for a fault of the service (logged, not shown to the client).
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"reflect"
	"time"

	"bookshop/shipping/internal/estimate"
	"bookshop/shipping/internal/ratelimit"
)

// maxBodyBytes is the largest request body accepted.
const maxBodyBytes = 1 << 20

// Config configures the handler.
type Config struct {
	// Estimate computes estimates. Nil means estimate.Compute.
	Estimate func(estimate.Request) (estimate.Estimate, error)
	// Limiter limits POST /estimate per client IP address. Nil means no limit.
	Limiter *ratelimit.Limiter
	// Logger gets a record for every request, and the details of internal errors. Nil discards
	// them.
	Logger *slog.Logger
}

// New returns the service's HTTP handler.
func New(cfg Config) http.Handler {
	if cfg.Estimate == nil {
		cfg.Estimate = estimate.Compute
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.New(slog.DiscardHandler)
	}

	var est http.Handler = &estimateHandler{compute: cfg.Estimate, logger: cfg.Logger}
	if cfg.Limiter != nil {
		est = limit(cfg.Limiter, est)
	}
	mux := http.NewServeMux()
	mux.Handle("/estimate", est)
	mux.HandleFunc("/healthz", healthz)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	return logRequests(cfg.Logger, mux)
}

func healthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		methodNotAllowed(w, r, "GET, HEAD")
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	io.WriteString(w, "ok")
}

// estimateRequest is the body of POST /estimate.
type estimateRequest struct {
	Destination string        `json:"destination"`
	Date        string        `json:"date"`
	Items       []itemRequest `json:"items"`
}

type itemRequest struct {
	SKU         string `json:"sku"`
	WeightGrams int    `json:"weightGrams"`
	Qty         int    `json:"qty"`
}

// estimateResponse is the answer to POST /estimate.
type estimateResponse struct {
	Destination string           `json:"destination"`
	Currency    string           `json:"currency"`
	Boxes       int              `json:"boxes"`
	WeightGrams int              `json:"weightGrams"`
	Options     []optionResponse `json:"options"`
}

type optionResponse struct {
	Service      string `json:"service"`
	Carrier      string `json:"carrier"`
	CostCents    int64  `json:"costCents"`
	BusinessDays int    `json:"businessDays"`
	EtaDate      string `json:"etaDate"`
}

type estimateHandler struct {
	compute func(estimate.Request) (estimate.Estimate, error)
	logger  *slog.Logger
}

func (h *estimateHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodNotAllowed(w, r, http.MethodPost)
		return
	}
	var body estimateRequest
	if status, msg := decode(w, r, &body); status != 0 {
		writeError(w, status, msg)
		return
	}
	req, err := body.toRequest()
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	est, err := h.compute(req)
	var invalid *estimate.ValidationError
	switch {
	case errors.As(err, &invalid):
		writeError(w, http.StatusBadRequest, invalid.Message)
		return
	case err != nil:
		h.logger.ErrorContext(r.Context(), "estimate failed", "err", err, "destination", req.Destination)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, toResponse(est))
}

// toRequest converts the wire format; the estimate package validates the rest. A missing date
// is left zero.
func (b estimateRequest) toRequest() (estimate.Request, error) {
	var date time.Time
	if b.Date != "" {
		var err error
		if date, err = time.Parse(time.DateOnly, b.Date); err != nil {
			return estimate.Request{}, fmt.Errorf("date %q is not a valid YYYY-MM-DD date", b.Date)
		}
	}
	req := estimate.Request{Destination: b.Destination, Date: date, Items: make([]estimate.Item, len(b.Items))}
	for i, it := range b.Items {
		req.Items[i] = estimate.Item{SKU: it.SKU, WeightGrams: it.WeightGrams, Qty: it.Qty}
	}
	return req, nil
}

func toResponse(est estimate.Estimate) estimateResponse {
	resp := estimateResponse{
		Destination: est.Destination,
		Currency:    est.Currency,
		Boxes:       est.Boxes,
		WeightGrams: est.WeightGrams,
		Options:     make([]optionResponse, len(est.Options)),
	}
	for i, o := range est.Options {
		resp.Options[i] = optionResponse{
			Service:      string(o.Service),
			Carrier:      o.Carrier,
			CostCents:    o.CostCents,
			BusinessDays: o.BusinessDays,
			EtaDate:      o.ETA.Format(time.DateOnly),
		}
	}
	return resp
}

// decode reads a single JSON object from the request body into v. On failure it returns the
// status and message to answer with.
func decode(w http.ResponseWriter, r *http.Request, v any) (status int, msg string) {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes))
	err := dec.Decode(v)
	if err == nil {
		// Anything but white space after the object is an error too.
		var extra json.RawMessage
		switch err = dec.Decode(&extra); err {
		case io.EOF:
			return 0, ""
		case nil:
			return http.StatusBadRequest, "request body must contain a single JSON object"
		}
	}

	var (
		tooLarge  *http.MaxBytesError
		syntax    *json.SyntaxError
		wrongType *json.UnmarshalTypeError
	)
	switch {
	case errors.As(err, &tooLarge):
		return http.StatusRequestEntityTooLarge, fmt.Sprintf("request body is larger than %d bytes", tooLarge.Limit)
	case errors.Is(err, io.EOF):
		return http.StatusBadRequest, "request body is empty"
	case errors.Is(err, io.ErrUnexpectedEOF):
		return http.StatusBadRequest, "request body is not valid JSON: unexpected end of input"
	case errors.As(err, &syntax):
		return http.StatusBadRequest, fmt.Sprintf("request body is not valid JSON: %v (at byte %d)", syntax, syntax.Offset)
	case errors.As(err, &wrongType) && wrongType.Field == "":
		return http.StatusBadRequest, "request body must be a JSON object"
	case errors.As(err, &wrongType):
		return http.StatusBadRequest, fmt.Sprintf("%s: expected %s, got %s", wrongType.Field, jsonType(wrongType.Type), wrongType.Value)
	default:
		return http.StatusBadRequest, fmt.Sprintf("request body is not valid JSON: %v", err)
	}
}

// jsonType names the JSON type that decodes into t.
func jsonType(t reflect.Type) string {
	switch t.Kind() {
	case reflect.String:
		return "a string"
	case reflect.Int:
		return "an integer"
	case reflect.Slice:
		return "an array"
	case reflect.Struct:
		return "an object"
	default:
		return t.String()
	}
}

func methodNotAllowed(w http.ResponseWriter, r *http.Request, allow string) {
	w.Header().Set("Allow", allow)
	writeError(w, http.StatusMethodNotAllowed, fmt.Sprintf("method %s is not allowed; use %s", r.Method, allow))
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	// The status is sent; an error here means the client went away.
	_ = json.NewEncoder(w).Encode(v)
}
