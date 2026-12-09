// =============================================================================
// throttle.js - wrong-password counter per GenID, so the app pauses sign-in
// BEFORE Active Directory locks the user's Windows account.
// In memory: run ONE Node process (no PM2 cluster); a restart clears it.
// =============================================================================

const config = require('../config');

const failures = new Map();
const now = () => Date.now() / 1000;
const { maxFailures, windowSeconds, pauseSeconds } = config.login;

/** Seconds left in the pause for this key (0 = may try). */
function pauseRemaining(key) {
    const entry = failures.get(key);
    if (!entry) return 0;
    const t = now();
    if (entry.pausedUntil > t) return Math.ceil(entry.pausedUntil - t);
    if (t - entry.firstAt > windowSeconds) failures.delete(key);
    return 0;
}

/** Record a wrong password; returns attempts left before the pause. */
function recordFailure(key) {
    const t = now();
    let entry = failures.get(key);
    if (!entry || t - entry.firstAt > windowSeconds) entry = { count: 0, firstAt: t, pausedUntil: 0 };
    entry.count += 1;
    if (entry.count >= maxFailures) entry.pausedUntil = t + pauseSeconds;
    failures.set(key, entry);
    return Math.max(0, maxFailures - entry.count);
}

const clear = (key) => failures.delete(key);

// Drop stale entries every 10 minutes so the map cannot grow without bound
setInterval(() => {
    const t = now();
    for (const [k, e] of failures) if (e.pausedUntil < t && t - e.firstAt > windowSeconds) failures.delete(k);
}, 10 * 60 * 1000).unref();

module.exports = { pauseRemaining, recordFailure, clear, pauseSeconds };
