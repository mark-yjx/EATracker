// Session keep-alive (docs/auth-api.md): reads and polling do not extend the 30-minute idle expiry, so a
// person who is only browsing would be signed out. A deliberate interaction may call GET /api/me with
// X-User-Activity: 1. The call is throttled, and background timers must never use it.

export const ACTIVITY_PING_INTERVAL_MS = 5 * 60 * 1000

export const shouldPing = (lastPingAt: number, now: number, intervalMs = ACTIVITY_PING_INTERVAL_MS) =>
  now - lastPingAt >= intervalMs
