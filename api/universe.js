import { gunzipSync } from "node:zlib";
import { istDate } from "../lib/server.js";

const INSTRUMENTS_URL = "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz";

function parseInstrumentFile(buffer) {
  const parse = (value) => {
    const text = value.toString("utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  };
  try { return parse(buffer); }
  catch {
    try { return parse(gunzipSync(buffer)); }
    catch { throw new Error("Could not decode Upstox NSE instrument file."); }
  }
}

export function selectUniverse(records, today) {
  const startOfDay = Date.parse(today + "T00:00:00+05:30");
  const equities = new Map(records
    .filter((row) => row.segment === "NSE_EQ" && row.instrument_type === "EQ")
    .map((row) => [row.instrument_key, row]));
  const byUnderlying = new Map();
  for (const future of records) {
    if (future.segment !== "NSE_FO" || future.instrument_type !== "FUT" ||
        future.underlying_type !== "EQUITY") continue;
    const expiry = typeof future.expiry === "number" ? future.expiry : Date.parse(future.expiry);
    if (!Number.isFinite(expiry) || expiry < startOfDay) continue;
    const key = future.underlying_key;
    const equity = equities.get(key);
    if (!equity?.trading_symbol || byUnderlying.has(key)) continue;
    byUnderlying.set(key, {
      symbol: equity.trading_symbol,
      name: equity.name || equity.trading_symbol,
      instrumentKey: key
    });
  }
  return [...byUnderlying.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  try {
    const response = await fetch(INSTRUMENTS_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error("Upstox instrument list returned HTTP " + response.status);
    const records = parseInstrumentFile(Buffer.from(await response.arrayBuffer()));
    if (!Array.isArray(records)) throw new Error("Upstox NSE instrument file has an unexpected format.");

    const today = istDate();
    const stocks = selectUniverse(records, today);
    const nifty = records.find((row) =>
      row.segment === "NSE_INDEX" &&
      /nifty\s*50/i.test((row.trading_symbol || "") + " " + (row.name || ""))
    );
    if (!stocks.length) throw new Error("No active NSE F&O equity contracts were found in the Upstox instrument file.");
    return res.status(200).json({
      stocks,
      count: stocks.length,
      benchmark: nifty?.instrument_key || "NSE_INDEX|Nifty 50",
      updatedAt: new Date().toISOString()
    });
  } catch (error) {
    return res.status(502).json({ error: error.message || "Could not load the F&O universe." });
  }
}
