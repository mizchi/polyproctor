// Package ratelimit limits how often each client may call the service, with one token bucket per
// client.
//
// A client's bucket starts full with Burst tokens and refills at Rate tokens per second up to Burst;
// each request takes one token. Buckets of clients that have been idle long enough to refill are
// dropped, at most once per minute, so that the limiter does not grow with every client ever seen.
package ratelimit

import (
	"errors"
	"math"
	"sync"
	"time"
)

// sweepInterval is how often idle buckets are dropped.
const sweepInterval = time.Minute

// Config configures a Limiter.
type Config struct {
	// Rate is the number of tokens added to a bucket per second.
	Rate float64
	// Burst is the size of a bucket: the requests a client may make at once.
	Burst int
	// Now is the clock. Nil means time.Now.
	Now func() time.Time
}

// Limiter is a set of token buckets keyed by client. It is safe for concurrent use.
type Limiter struct {
	rate  float64
	burst float64
	now   func() time.Time

	mu        sync.Mutex
	buckets   map[string]*bucket
	lastSweep time.Time
}

type bucket struct {
	tokens  float64
	updated time.Time
}

// New returns a Limiter. Rate must be positive and Burst at least 1.
func New(cfg Config) (*Limiter, error) {
	if !(cfg.Rate > 0) {
		return nil, errors.New("ratelimit: rate must be positive")
	}
	if cfg.Burst < 1 {
		return nil, errors.New("ratelimit: burst must be at least 1")
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	return &Limiter{rate: cfg.Rate, burst: float64(cfg.Burst), now: now, buckets: map[string]*bucket{}}, nil
}

// Allow takes a token from the client's bucket. If the bucket is empty it reports false and how
// long until the next token, rounded up so that a client waiting that long gets one.
func (l *Limiter) Allow(client string) (ok bool, retryAfter time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.sweep(now)

	b, found := l.buckets[client]
	if !found {
		b = &bucket{tokens: l.burst, updated: now}
		l.buckets[client] = b
	}
	l.refill(b, now)
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	return false, time.Duration(math.Ceil((1 - b.tokens) / l.rate * float64(time.Second)))
}

// refill adds the tokens earned since the bucket was last updated. A clock that goes backwards
// earns nothing.
func (l *Limiter) refill(b *bucket, now time.Time) {
	if elapsed := now.Sub(b.updated); elapsed > 0 {
		b.tokens = min(l.burst, b.tokens+elapsed.Seconds()*l.rate)
		b.updated = now
	}
}

// sweep drops the buckets that have refilled completely: for those clients, a new full bucket is
// the same.
func (l *Limiter) sweep(now time.Time) {
	if now.Sub(l.lastSweep) < sweepInterval {
		return
	}
	l.lastSweep = now
	for client, b := range l.buckets {
		l.refill(b, now)
		if b.tokens >= l.burst {
			delete(l.buckets, client)
		}
	}
}
