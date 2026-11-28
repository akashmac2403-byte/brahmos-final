import { isSameOrigin, requireUpstox, upstoxGet } from "../lib/server.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!isSameOrigin(req)) return res.status(403).json({ error: "Origin check failed" });
  const session = requireUpstox(req, res);
  if (!session) return;
  const keys = req.body?.instrumentKeys;
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 500 ||
    keys.some((key) => !/^NSE_EQ\|[A-Z0-9]+$/.test(String(key)))) {
    return res.status(400).json({ error: "Send 1 to 500 valid NSE equity keys." });
  }
  try {
    const payload = await upstoxGet(session.token, "/v3/market-quote/quotes?instrument_key=" +
      encodeURIComponent([...new Set(keys)].join(",")));
    const quotes = {};
    for (const value of Object.values(payload?.data || {})) {
      const key = value?.instrument_token;
      const lastPrice = Number(value?.last_price);
      if (key && Number.isFinite(lastPrice) && lastPrice > 0) {
        quotes[key] = { lastPrice, timestamp: value.timestamp || null };
      }
    }
    return res.status(200).json({ quotes });
  } catch (error) {
    const invalidToken = error.status === 401 || (error.status === 403 && /token|auth/i.test(error.message));
    return res.status(invalidToken ? 401 : error.status === 429 ? 429 : 502).json({
      error: invalidToken ? "UPSTOX_TOKEN_EXPIRED" :
        error.status === 429 ? "UPSTOX_RATE_LIMIT" : "QUOTES_UNAVAILABLE",
      message: error.status === 429 ? "Upstox quote limit reached; retry later." : error.message
    });
  }
}
