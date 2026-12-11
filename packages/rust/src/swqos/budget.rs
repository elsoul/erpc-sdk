//! The per-identity connection budget, counted across every region in this
//! process.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Mutex, OnceLock, PoisonError},
    time::{Duration, Instant},
};

const WINDOW: Duration = Duration::from_secs(60);

type Ledger = HashMap<[u8; 32], VecDeque<Instant>>;

fn ledger() -> &'static Mutex<Ledger> {
    static LEDGER: OnceLock<Mutex<Ledger>> = OnceLock::new();
    LEDGER.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Counts one connection attempt for `identity`, or returns how long until
/// the oldest counted attempt leaves the one-minute window.
pub(crate) fn take(identity: &[u8; 32], limit: usize) -> Result<(), Duration> {
    let now = Instant::now();
    let mut ledger = ledger().lock().unwrap_or_else(PoisonError::into_inner);
    let attempts = ledger.entry(*identity).or_default();
    while attempts
        .front()
        .is_some_and(|attempt| now.duration_since(*attempt) >= WINDOW)
    {
        attempts.pop_front();
    }
    if attempts.len() >= limit {
        let oldest = attempts.front().copied().unwrap_or(now);
        return Err(WINDOW.saturating_sub(now.duration_since(oldest)));
    }
    attempts.push_back(now);
    Ok(())
}
