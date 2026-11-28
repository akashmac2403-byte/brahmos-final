import { isSameOrigin, requireUpstox, shiftDate, upstoxGet, istDate } from "../lib/server.js";

// 5-minute history for the in-browser backtest. One instrument per call, fetched in
// 28-day windows (Upstox allows about one month per minute-candle request).
// Candles are returned compact: [time, open, high, low, close, volume].
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!isSameOrigin(req)) return res.status(403).json({ error: "Origin check failed" });
  const session = requireUpstox(req, res);
  if (!session) return;
  const key = String(req.body?.instrumentKey || "");
  if (!/^(NSE_EQ\|[A-Z0-9]+|NSE_INDEX\|.+)$/.test(key)) return res.status(400).json({ error: "Invalid instrument key." });
  const months = Math.min(12, Math.max(1, Math.round(Number(req.body?.months) || 6)));
  const end = istDate();
  const start = shiftDate(end, -Math.round(months * 30.5) - 35); // extra ~5 weeks for indicator warm-up
  const windows = [];
  for (let to = end; to > start; to = shiftDate(to, -28)) {
    const from = shiftDate(to, -27) < start ? start : shiftDate(to, -27);
    windows.push([from, to]);
  }
  try {
    const parts = [];
    for (const [from, to] of windows) {
      const body = await upstoxGet(session.token, "/v3/historical-candle/" + encodeURIComponent(key) + "/minutes/5/" + to + "/" + from);
      parts.push(...(body?.data?.candles || []));
    }
    const seen = new Set();
    const candles = [];
    for (const row of parts) {
      const t = row[0];
      if (!t || seen.has(t)) continue;
      seen.add(t);
      candles.push([t, +row[1], +row[2], +row[3], +row[4], +(row[5] || 0)]);
    }
    candles.sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
    return res.status(200).json({ instrumentKey: key, from: start, to: end, candles });
  } catch (error) {
    if (error.status === 401) return res.status(401).json({ error: "UPSTOX_TOKEN_EXPIRED", message: "Reconnect Upstox and retry." });
    if (error.status === 429) return res.status(429).json({ error: "UPSTOX_RATE_LIMIT", message: "Upstox rate limit reached. Wait before retrying." });
    return res.status(502).json({ error: "UPSTOX_ERROR", message: error.message });
  }
}
