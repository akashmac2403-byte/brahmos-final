// Morning watchlist (v1.7): the user's Chartink "futures segment" screener, run on closed 5-minute candles.
// A stock passes on a candle [0] when ALL six rules hold:
//  1. Close > EMA(daily close, 20)          (daily EMA, today's daily close = this candle's close)
//  2. Volume > 2 x SMA(volume, 20)          (average of the previous 20 five-minute candles)
//  3. Close > [-1] Max(5, daily high)       (highest daily high of the last 5 days as of the previous candle,
//                                            today's running high included)
//  4. Close >= High x 0.95
//  5. Close > Open
//  6. Close > previous 5-minute close
// Data is NSE cash (Upstox NSE_EQ), not futures, so volume-based hits can differ a little from Chartink.
const DAY_MS = 5 * 60 * 1000;
const ist = (t) => new Date(Date.parse(t) + 330 * 60000).toISOString();
export const dayKey = (t) => ist(t).slice(0, 10);
export const clock = (t) => ist(t).slice(11, 16);

export const RULES = { emaLen: 20, volLen: 20, volMult: 2, highDays: 5, closeVsHigh: 0.95 };

function merge(a, b) {
  const map = new Map();
  for (const bar of [...(a || []), ...(b || [])]) if (bar?.t) map.set(Date.parse(bar.t), bar);
  return [...map.values()].sort((x, y) => Date.parse(x.t) - Date.parse(y.t));
}

// Returns { hits: [{time, candleTime, close, chg, volX}], prevClose, ltp, chgNow } or null.
export function evaluateWatchlist({ dailyBars, historicalFiveMinute, currentFiveMinute, now = new Date(), rules = RULES }) {
  const all = merge(historicalFiveMinute, currentFiveMinute).filter((bar) => Date.parse(bar.t) + DAY_MS <= now.getTime());
  if (!all.length) return null;
  const today = dayKey(all.at(-1).t);
  const prior = (dailyBars || []).filter((bar) => dayKey(bar.t) < today);
  if (prior.length < rules.emaLen + 5) return null;
  const alpha = 2 / (rules.emaLen + 1);
  let ema = prior[0].c;
  for (let k = 1; k < prior.length; k++) ema = alpha * prior[k].c + (1 - alpha) * ema;
  const prevClose = prior.at(-1).c;
  const priorHighs = prior.slice(-rules.highDays).map((bar) => bar.h);
  const priorHighsShort = prior.slice(-(rules.highDays - 1)).map((bar) => bar.h);
  const first = all.findIndex((bar) => dayKey(bar.t) === today);
  if (first < 1) return null;
  const hits = [];
  let dayHigh = -Infinity;
  for (let j = first; j < all.length; j++) {
    const bar = all[j];
    const prev = all[j - 1];
    // [-1] Max(5, daily high): on the first candle the previous candle is yesterday, so 5 prior days;
    // later candles use 4 prior days + today's high up to the previous candle.
    const maxHigh = j === first ? Math.max(...priorHighs) : Math.max(...priorHighsShort, dayHigh);
    const window = all.slice(Math.max(0, j - rules.volLen), j);
    const avgVol = window.length === rules.volLen ? window.reduce((s, x) => s + x.v, 0) / rules.volLen : NaN;
    const emaNow = alpha * bar.c + (1 - alpha) * ema;
    const pass = bar.c > emaNow && avgVol > 0 && bar.v > rules.volMult * avgVol && bar.c > maxHigh &&
      bar.c >= rules.closeVsHigh * bar.h && bar.c > bar.o && bar.c > prev.c;
    if (pass) hits.push({ time: clock(bar.t), candleTime: bar.t, close: bar.c,
      chg: 100 * (bar.c / prevClose - 1), volX: bar.v / avgVol });
    dayHigh = Math.max(dayHigh, bar.h);
  }
  const ltp = all.at(-1).c;
  return { hits, prevClose, ltp, chgNow: 100 * (ltp / prevClose - 1), lastCandleTime: all.at(-1).t };
}
