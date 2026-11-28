const DAY = 5 * 60 * 1000;
const dateCache = new Map();
const offsetCache = new Map();
const dateKey = (t) => {
  if (!dateCache.has(t)) dateCache.set(t, new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t)));
  return dateCache.get(t);
};
const offset = (t) => {
  if (offsetCache.has(t)) return offsetCache.get(t);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t));
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const value = Number(v.hour) * 60 + Number(v.minute) - 555;
  offsetCache.set(t, value);
  return value;
};
const clock = (t) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t));
function merge(first, second) {
  const map = new Map();
  for (const bar of [...(first || []), ...(second || [])]) if (bar?.t) map.set(Date.parse(bar.t), bar);
  return [...map.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}
function niftySeries(history, current, today, now) {
  const bars = merge(history, current).filter((bar) => Date.parse(bar.t) + DAY <= now.getTime());
  const out = new Map();
  let prev = NaN;
  const alpha = 2 / 21;
  const todayBars = bars.filter((b) => dateKey(b.t) === today);
  const dayOpen = todayBars[0]?.o;
  for (const bar of bars) {
    prev = Number.isFinite(prev) ? alpha * bar.c + (1 - alpha) * prev : bar.c;
    if (dateKey(bar.t) === today) out.set(Date.parse(bar.t), {
      close: bar.c, ema: prev, change: dayOpen > 0 ? 100 * (bar.c / dayOpen - 1) : NaN
    });
  }
  return out;
}
export function evaluateS1({ symbol, dailyBars, historicalFiveMinute, currentFiveMinute, benchmarkBars,
  benchmarkHistory = [], now = new Date(), riskRs = 1000 }) {
  const today = dateKey(now);
  const daily = (dailyBars || []).filter((bar) => dateKey(bar.t) < today).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  if (daily.length < 252) return [{ symbol, status: "NO_DATA", detail: "S1 needs 252 prior daily candles." }];
  const last = daily.at(-1);
  const high52 = Math.max(...daily.slice(-252).map((b) => b.h));
  const low52 = Math.min(...daily.slice(-252).map((b) => b.l));
  const ath = Math.max(...daily.map((b) => b.h));
  const atl = Math.min(...daily.map((b) => b.l));
  const all = merge(historicalFiveMinute, currentFiveMinute).filter((bar) => Date.parse(bar.t) + DAY <= now.getTime());
  const current = all.filter((bar) => dateKey(bar.t) === today);
  if (!current.length) return [];
  const dayOpen = current[0].o;
  const gap = last.c > 0 ? 100 * (dayOpen / last.c - 1) : NaN;
  const gapDown = dayOpen < last.c;
  const nifty = niftySeries(benchmarkHistory, benchmarkBars, today, now);
  let retestedYL = false;
  let pending = null;
  let previousMaster = null;
  const output = [];
  for (let i = 0; i < all.length; i++) {
    const b = all[i];
    if (dateKey(b.t) !== today || offset(b.t) < 0 || offset(b.t) >= 375) continue;
    const prev = all[i - 1];
    const avg = i >= 19 ? all.slice(i - 19, i + 1).reduce((sum, row) => sum + row.v, 0) / 20 : NaN;
    const rvol = avg > 0 ? b.v / avg : NaN;
    const stars = rvol >= 6.5 ? 3 : rvol >= 4 ? 2 : rvol >= 2 ? 1 : 0;
    const upBreak = prev && ((b.c > last.h && prev.c <= last.h) ||
      (b.c > high52 && prev.c <= high52) || (b.c > ath && prev.c <= ath));
    const downBreak = prev && ((b.c < last.l && prev.c >= last.l) ||
      (b.c < low52 && prev.c >= low52) || (b.c < atl && prev.c >= atl));
    if (gapDown && b.h >= last.l) retestedYL = true;
    const retestReject = gapDown && retestedYL && b.h >= last.l && b.c < last.l;
    const masterBuy = b.c > b.o && stars >= 1 && upBreak;
    const masterSell = b.c < b.o && stars >= 1 && (!gapDown || retestedYL) && (downBreak || retestReject);
    // Early-warning rows (do not change S1 signals): starred master candles with the same S1 filters.
    if (masterBuy || masterSell) {
      const mDir = masterBuy ? 1 : -1;
      const mn = nifty.get(Date.parse(b.t));
      const mRs = mDir * (100 * (b.c / last.c - 1) - mn?.change);
      const mAligned = mn && (mDir === 1 ? mn.close > mn.ema && mn.change >= -0.2 : mn.close < mn.ema && mn.change <= 0.2);
      const mFiltersOK = stars >= 2 && (!Number.isFinite(gap) || mDir * gap < 1.5) && offset(b.t) < 225 &&
        Boolean(mAligned || (Number.isFinite(mRs) && mRs >= 2));
      output.push({ symbol, strategy: "S1", side: mDir === 1 ? "BUY" : "SELL", status: "MASTER",
        setup: "S1 MASTER", time: clock(b.t), candleTime: b.t, stars, filtersOK: mFiltersOK, rs: mRs });
    }
    if (pending && i > pending.readyIndex) {
      const stopped = pending.dir === 1 ? b.l <= pending.stop : b.h >= pending.stop;
      if (stopped) pending = null;
      else if ((pending.dir === 1 && b.c > pending.trigger) || (pending.dir === -1 && b.c < pending.trigger)) {
        const dir = pending.dir;
        const n = nifty.get(Date.parse(b.t));
        const niftyChg = n?.change;
        const stockChg = 100 * (b.c / last.c - 1);
        const rs = dir * (stockChg - niftyChg);
        const gapOK = !Number.isFinite(gap) || dir * gap < 1.5;
        const timeOK = offset(b.t) < 225;
        const starsOK = pending.stars >= 2;
        const aligned = n && (dir === 1 ? n.close > n.ema && n.change >= -0.2 : n.close < n.ema && n.change <= 0.2);
        const niftyOK = Boolean(aligned || (Number.isFinite(rs) && rs >= 2));
        const reasons = [];
        if (!gapOK) reasons.push("S1 gap chase");
        if (!timeOK) reasons.push("After 13:00 IST");
        if (!starsOK) reasons.push("Master candle below 2 stars");
        if (!niftyOK) reasons.push("NIFTY against the trade and relative strength below 2%");
        const risk = Math.abs(b.c - pending.stop);
        output.push({ symbol, strategy: "S1", side: dir === 1 ? "BUY" : "SELL",
          status: reasons.length ? "BLOCKED" : "SIGNAL", setup: "S1 BREAKOUT", time: clock(b.t),
          candleTime: b.t, entry: b.c, stop: pending.stop,
          t1: b.c + dir * risk, t2: b.c + dir * 2 * risk,
          riskPct: b.c > 0 ? 100 * risk / b.c : NaN, rvol, score: pending.stars,
          stars: pending.stars, rs, niftyChange: niftyChg, gapPct: gap,
          quantity: risk > 0 ? Math.floor(riskRs / risk) : null,
          exitPlan: "Full quantity to T2", reasons });
        pending = null;
      }
    }
    if (previousMaster && prev && dateKey(prev.t) === today) {
      const inside = b.h <= prev.h && b.l >= prev.l;
      const higherHigh = b.h > prev.h && b.l >= prev.l;
      const lowerLow = b.l < prev.l && b.h <= prev.h;
      if (previousMaster.dir === 1 && (inside || higherHigh)) {
        pending = { dir: 1, stars: previousMaster.stars, readyIndex: i,
          trigger: inside ? prev.h : b.h, stop: b.l };
      } else if (previousMaster.dir === -1 && ((inside && b.c < b.o) || lowerLow)) {
        pending = { dir: -1, stars: previousMaster.stars, readyIndex: i,
          trigger: inside ? prev.l : b.l, stop: b.h };
      }
    }
    previousMaster = masterBuy ? { dir: 1, stars } : masterSell ? { dir: -1, stars } : null;
  }
  // Still waiting for the trigger at the latest closed candle: expose trigger/stop so an order can be pre-placed.
  if (pending && all[pending.readyIndex]) {
    const risk = Math.abs(pending.trigger - pending.stop);
    output.push({ symbol, strategy: "S1", side: pending.dir === 1 ? "BUY" : "SELL", status: "ARMED",
      setup: "S1 ARMED", time: clock(all[pending.readyIndex].t), candleTime: all[pending.readyIndex].t,
      entry: pending.trigger, stop: pending.stop, t1: pending.trigger + pending.dir * risk,
      t2: pending.trigger + pending.dir * 2 * risk, stars: pending.stars, score: pending.stars,
      quantity: risk > 0 ? Math.floor(riskRs / risk) : null,
      reasons: ["Trigger: a 5-minute close " + (pending.dir === 1 ? "above " : "below ") + pending.trigger.toFixed(2) +
        " before the stop " + pending.stop.toFixed(2) + " is touched"] });
  }
  return output;
}

export function applyDayLimits(entries, todayBars) {
  const sorted = entries.filter((item) => item.candleTime).sort((a, b) =>
    Date.parse(a.candleTime) - Date.parse(b.candleTime) || (a.strategy === "BRAHMOS" ? -1 : 1));
  const bars = merge(todayBars, []);
  let trades = 0;
  let stops = 0;
  const active = [];
  for (const item of sorted) {
    const time = Date.parse(item.candleTime);
    for (const trade of active) {
      if (!trade.active) continue;
      for (const bar of bars) {
        const t = Date.parse(bar.t);
        if (t <= trade.time || t >= time) continue;
        trade.time = t;
        const stop = trade.t1Hit && trade.strategy !== "S1" ? trade.entry : trade.stop;
        const stopTouched = trade.side === "BUY" ? bar.l <= stop : bar.h >= stop;
        if (stopTouched) {
          if (!trade.t1Hit || trade.strategy === "S1") stops++;
          trade.active = false;
          break;
        }
        if (!trade.t1Hit && (trade.side === "BUY" ? bar.h >= trade.t1 : bar.l <= trade.t1)) trade.t1Hit = true;
        if (trade.side === "BUY" ? bar.h >= trade.t2 : bar.l <= trade.t2) { trade.active = false; break; }
      }
    }
    if (item.status !== "SIGNAL") continue;
    const same = active.find((trade) => trade.active && trade.strategy === "BRAHMOS" &&
      item.strategy === "S1" && trade.side === item.side);
    if (same) { item.status = "CONFIRMS"; item.reasons = ["S1 agrees with active Brahmos; no second position"]; continue; }
    if (trades >= 3 || stops >= 2) {
      item.status = "BLOCKED";
      item.reasons = ["Day limit: " + trades + " trades, " + stops + " stop losses"];
      continue;
    }
    trades++;
    const risk = Math.abs(item.entry - item.stop);
    item.quantity = risk > 0 ? Math.floor(1000 / risk) : null;
    active.push({ ...item, time, active: true, t1Hit: false });
  }
  return entries;
}
