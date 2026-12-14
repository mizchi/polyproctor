package ratelimit

import (
	"math"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeClock is a clock that moves only when told to.
type fakeClock struct{ t time.Time }

func (c *fakeClock) Now() time.Time          { return c.t }
func (c *fakeClock) Advance(d time.Duration) { c.t = c.t.Add(d) }

func newFake(t *testing.T, rate float64, burst int) (*Limiter, *fakeClock) {
	t.Helper()
	clock := &fakeClock{t: time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)}
	l, err := New(Config{Rate: rate, Burst: burst, Now: clock.Now})
	if err != nil {
		t.Fatal(err)
	}
	return l, clock
}

// take calls Allow n times and returns how many were allowed.
func take(l *Limiter, client string, n int) int {
	allowed := 0
	for range n {
		if ok, _ := l.Allow(client); ok {
			allowed++
		}
	}
	return allowed
}

func TestAllowSpendsTheBurst(t *testing.T) {
	l, _ := newFake(t, 2, 3)
	if got := take(l, "10.0.0.1", 3); got != 3 {
		t.Fatalf("allowed %d of the first 3 requests, want 3", got)
	}
	ok, retry := l.Allow("10.0.0.1")
	if ok || retry != 500*time.Millisecond {
		t.Errorf("4th request: Allow = %v, %v; want false, 500ms", ok, retry)
	}
}

func TestAllowRefillsAtRate(t *testing.T) {
	l, clock := newFake(t, 2, 4)
	take(l, "c", 4)

	clock.Advance(500 * time.Millisecond)
	if got := take(l, "c", 2); got != 1 {
		t.Errorf("after 0.5s at 2/s: allowed %d, want 1", got)
	}

	// A long pause refills the bucket only up to the burst.
	clock.Advance(time.Hour)
	if got := take(l, "c", 10); got != 4 {
		t.Errorf("after an hour: allowed %d, want the burst of 4", got)
	}

	// A clock stepping backwards earns no tokens, and stepping forward again earns them from
	// the latest time seen.
	clock.Advance(-10 * time.Second)
	if got := take(l, "c", 1); got != 0 {
		t.Errorf("after the clock went back: allowed %d, want 0", got)
	}
	clock.Advance(10*time.Second + 500*time.Millisecond)
	if got := take(l, "c", 2); got != 1 {
		t.Errorf("0.5s after the latest time: allowed %d, want 1", got)
	}
}

func TestRetryAfterIsTimeToNextToken(t *testing.T) {
	l, clock := newFake(t, 3, 1)
	take(l, "c", 1)

	ok, retry := l.Allow("c")
	// A third of a second, rounded up to the nanosecond.
	if want := 333_333_334 * time.Nanosecond; ok || retry != want {
		t.Fatalf("Allow = %v, %v; want false, %v", ok, retry, want)
	}
	clock.Advance(retry - time.Nanosecond)
	if ok, _ := l.Allow("c"); ok {
		t.Fatal("allowed a nanosecond before the advertised retry time")
	}
	clock.Advance(time.Nanosecond)
	if ok, _ := l.Allow("c"); !ok {
		t.Fatal("not allowed at the advertised retry time")
	}
}

func TestClientsHaveSeparateBuckets(t *testing.T) {
	l, _ := newFake(t, 1, 2)
	if got := take(l, "10.0.0.1", 5); got != 2 {
		t.Errorf("first client: allowed %d of 5, want 2", got)
	}
	if got := take(l, "10.0.0.2", 5); got != 2 {
		t.Errorf("second client: allowed %d of 5, want 2", got)
	}
}

func TestIdleBucketsAreDropped(t *testing.T) {
	l, clock := newFake(t, 1, 10)
	size := func() int {
		l.mu.Lock()
		defer l.mu.Unlock()
		return len(l.buckets)
	}

	take(l, "idle", 1) // the first call also sweeps (nothing yet)
	clock.Advance(55 * time.Second)
	take(l, "busy", 10)
	clock.Advance(6 * time.Second)
	take(l, "new", 1) // a minute after the last sweep: "idle" has refilled, "busy" has 6 tokens
	if got := size(); got != 2 {
		t.Fatalf("after the sweep: %d buckets, want 2 (busy, new)", got)
	}
	if got := take(l, "busy", 7); got != 6 {
		t.Errorf("busy client after the sweep: allowed %d, want the 6 tokens it had", got)
	}

	clock.Advance(39 * time.Second)
	take(l, "late", 1) // 39s after the sweep: no sweep yet
	if got := size(); got != 3 {
		t.Errorf("between sweeps: %d buckets, want 3", got)
	}
	clock.Advance(22 * time.Second)
	take(l, "last", 1)
	if got := size(); got != 1 {
		t.Errorf("after the second sweep: %d buckets, want 1", got)
	}
}

func TestNewRejectsInvalidConfig(t *testing.T) {
	for _, cfg := range []Config{
		{Rate: 0, Burst: 1},
		{Rate: -1, Burst: 1},
		{Rate: math.NaN(), Burst: 1},
		{Rate: 1, Burst: 0},
	} {
		if l, err := New(cfg); err == nil {
			t.Errorf("New(%+v) = %v, want an error", cfg, l)
		}
	}
}

func TestAllowIsSafeForConcurrentUse(t *testing.T) {
	l, _ := newFake(t, 1, 1_000)
	var allowed atomic.Int64
	var wg sync.WaitGroup
	for range 32 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			allowed.Add(int64(take(l, "shared", 50)))
		}()
	}
	wg.Wait()
	if got := allowed.Load(); got != 1_000 {
		t.Errorf("allowed %d of 1600 concurrent requests, want exactly the burst of 1000", got)
	}
}

// timing-sensitive: this test runs the limiter on the real clock. It sleeps for 2.5 token
// intervals (50ms at 50 tokens/s) and expects exactly two tokens back, with the third due in
// 10ms ± 4ms. time.Sleep only guarantees a minimum: every millisecond the goroutine wakes late
// adds 0.05 tokens and takes a millisecond off the retry time, so on a machine busy enough to
// delay the wake-up by more than 4ms the assertion fails. On an idle machine the delay is well
// under a millisecond.
func TestLimiterRefillsOnRealClock(t *testing.T) {
	l, err := New(Config{Rate: 50, Burst: 5})
	if err != nil {
		t.Fatal(err)
	}
	if got := take(l, "c", 5); got != 5 {
		t.Fatalf("allowed %d of the burst, want 5", got)
	}

	time.Sleep(50 * time.Millisecond)

	if got := take(l, "c", 2); got != 2 {
		t.Fatalf("after 50ms: allowed %d, want 2", got)
	}
	ok, retry := l.Allow("c")
	if ok {
		t.Fatal("after 50ms: a third token was available")
	}
	const want, tolerance = 10 * time.Millisecond, 4 * time.Millisecond
	if retry < want-tolerance || retry > want+tolerance {
		t.Errorf("retry after %v, want %v ± %v", retry, want, tolerance)
	}
}
