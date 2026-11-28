export function requireUpstox(req, res) {
  const token = process.env.UPSTOX_ACCESS_TOKEN;
  if (!token) {
    res.status(500).json({ error: "UPSTOX_ACCESS_TOKEN_MISSING", message: "Set UPSTOX_ACCESS_TOKEN in Vercel Environment Variables." });
    return null;
  }
  return { token };
}

export async function upstoxGet(token, path) {
  const response = await fetch("https://api.upstox.com" + path, {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    signal: AbortSignal.timeout(20000)
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; }
  catch { body = { message: text.slice(0, 400) }; }
  if (!response.ok) {
    const error = new Error(body?.errors?.[0]?.message || body?.message || "Upstox API returned HTTP " + response.status);
    error.status = response.status;
    throw error;
  }
  return body;
}

export function istDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

export function shiftDate(dateString, days) {
  const date = new Date(dateString + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function normalizeCandles(payload) {
  const candles = payload?.data?.candles || [];
  return candles.map((row) => ({
    t: row[0], o: Number(row[1]), h: Number(row[2]), l: Number(row[3]),
    c: Number(row[4]), v: Number(row[5] || 0), oi: Number(row[6] || 0)
  })).filter((bar) => bar.t && [bar.o, bar.h, bar.l, bar.c, bar.v].every(Number.isFinite))
    .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

export async function mapLimit(items, limit, fn) {
  const output = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try { output[index] = await fn(items[index], index); }
      catch (error) { output[index] = { error: error.message, status: error.status || 500 }; }
    }
  });
  await Promise.all(workers);
  return output;
}

export function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  try { return Boolean(host && new URL(origin).host === host); }
  catch { return false; }
}
