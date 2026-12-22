const ID_KEYS = new Set([
  'id', 'user_id', 'server_id', 'channel_id', 'message_id', 'sender_id',
  'owner_id', 'recipient', 'author', 'bot', 'role_id', 'before',
]);

export function idStr(value) {
  if (value == null) return value;
  return String(value);
}

export function idNum(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Bad id: ${value}`);
  return n;
}

export function stringifyIds(value) {
  if (Array.isArray(value)) return value.map(stringifyIds);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (ID_KEYS.has(k) && (typeof v === 'number' || typeof v === 'bigint')) out[k] = String(v);
    else out[k] = stringifyIds(v);
  }
  return out;
}
