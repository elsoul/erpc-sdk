package swqos

import (
	"sync"
	"time"
)

// budgetWindow is the span the per-identity connection budget is counted
// over.
const budgetWindow = time.Minute

// connectionLedger counts connection attempts per identity across every
// region and every Client in this process.
var connectionLedger = struct {
	sync.Mutex
	attempts map[[32]byte][]time.Time
}{attempts: map[[32]byte][]time.Time{}}

// takeConnection counts one connection attempt for identity. When limit
// attempts already fall in the last minute it counts nothing and returns how
// long until the oldest of them leaves the window.
func takeConnection(identity [32]byte, limit int) (retryAfter time.Duration, ok bool) {
	now := time.Now()
	connectionLedger.Lock()
	defer connectionLedger.Unlock()
	attempts := connectionLedger.attempts[identity]
	for len(attempts) > 0 && now.Sub(attempts[0]) >= budgetWindow {
		attempts = attempts[1:]
	}
	if len(attempts) >= limit {
		connectionLedger.attempts[identity] = attempts
		oldest := now
		if len(attempts) > 0 {
			oldest = attempts[0]
		}
		return max(budgetWindow-now.Sub(oldest), 0), false
	}
	connectionLedger.attempts[identity] = append(attempts, now)
	return 0, true
}
