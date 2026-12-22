export function reconnectDelay(attempt, jitter, initialDelayMs = 1000, maxDelayMs = 30000) {
  const shift = Math.min(Math.max(attempt - 1, 0), 20);
  const base = Math.min(initialDelayMs * 2 ** shift, maxDelayMs);
  const j = Math.min(Math.max(jitter, 0), 1);
  return Math.floor(base * (0.5 + 0.5 * j));
}
