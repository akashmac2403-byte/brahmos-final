import { annotateConfluence } from "./confluence.js";

// Shared by the live board and the backtest so both use exactly the same trade plan.
export const PLAN_MAX_TRADES = 10;
export const TAKE_KINDS = ["EARLY", "APLUS", "OPEN", "SECTOR", "S1_1STAR"];

// v1.6 plan (backtest Oct-Nov 2026, 227 F&O stocks, 38 sessions):
//   EARLY / A+ / S1 OPEN as v1.5, but SKIP when the stock's sector index is moving against the trade.
//   SECTOR  - plain Brahmos or amber (S1 filtered) row whose sector is top-3 in the trade direction.
//   S1_1STAR - S1 blocked only for a 1-star master, after the 09:25 candle, sector top-3 -> TAKE at half size.
// sectorOf(row) -> { label, rank, of, change } | null. null (no sector data) = neutral: no skip, no add.
export function applyPlan(results, { maxTrades = PLAN_MAX_TRADES, sectorOf = null } = {}) {
  const rows = results.filter((item) => ["SIGNAL", "BLOCKED", "CONFIRMS"].includes(item.status));
  const agreements = annotateConfluence(rows);
  const dayOf = (item) => new Date(Date.parse(item.candleTime) + 330 * 60000).toISOString().slice(0, 10);
  const sameKey = (a, b) => a.symbol === b.symbol && a.side === b.side && dayOf(a) === dayOf(b);
  const masters = results.filter((item) => item.status === "MASTER" && item.filtersOK);
  // EARLY: Brahmos SIGNAL while a same-side 2-star S1 master (passing S1 filters) already closed.
  for (const item of rows) {
    if (item.strategy !== "BRAHMOS" || item.status !== "SIGNAL") continue;
    item.early = masters.some((m) => sameKey(m, item) && Date.parse(m.candleTime) <= Date.parse(item.candleTime));
  }
  // ARMED: S1 waiting for its trigger on a stock that already has a same-side Brahmos SIGNAL.
  const armed = results.filter((item) => item.status === "ARMED" &&
    rows.some((r) => r.strategy === "BRAHMOS" && r.status === "SIGNAL" && sameKey(r, item)) &&
    !rows.some((r) => r.strategy === "S1" && r.status !== "BLOCKED" && sameKey(r, item)));
  for (const a of armed) {
    for (const r of rows) if (r.strategy === "BRAHMOS" && r.status === "SIGNAL" && sameKey(r, a)) r.armedPending = a.entry;
  }
  rows.push(...armed);
  const offsetOf = (item) => {
    const d = new Date(Date.parse(item.candleTime) + 330 * 60000);
    return d.getUTCHours() * 60 + d.getUTCMinutes() - 555;
  };
  rows.sort((a, b) => Date.parse(a.candleTime) - Date.parse(b.candleTime) || (a.strategy === "BRAHMOS" ? -1 : 1));
  // v1.5 trade plan (backtest 212 F&O stocks, 39 sessions): take only
  //   ⚡ EARLY  - Brahmos SIGNAL with a same-side 2-star S1 master already closed (entry at Brahmos candle)
  //   ★ A+      - S1 row of a Brahmos + S1 pair, unless already in via EARLY (entry at S1 candle)
  //   🚀 S1 OPEN - S1 signal on the 09:25 candle (opening breakout)
  // Plain Brahmos, amber pairs and later S1 signals are not taken. Max 4 new trades a day, one per stock.
  const taken = new Set();
  let takeCount = 0;
  for (const item of rows) {
    item.kind = null; item.take = undefined; item.skipReason = undefined; item.halfSize = false;
    item.sector = sectorOf && item.candleTime ? sectorOf(item) : null;
    if (item.status === "ARMED") { item.kind = "ARMED"; continue; }
    const sector = item.sector;
    const top3 = Boolean(sector && sector.rank <= 3 && sector.change > 0);
    const against = Boolean(sector && !(sector.change > 0));
    const isS1 = item.strategy === "S1" && (item.status === "SIGNAL" || item.status === "CONFIRMS");
    const brahmosSignal = item.strategy === "BRAHMOS" && item.status === "SIGNAL";
    const oneStarOnly = item.strategy === "S1" && item.status === "BLOCKED" &&
      (item.reasons || []).length === 1 && item.reasons[0] === "Master candle below 2 stars";
    if (brahmosSignal && item.early) item.kind = "EARLY";
    else if (isS1 && item.confluence === "confirmed") item.kind = "APLUS";
    else if (isS1 && offsetOf(item) < 15) item.kind = "OPEN";
    else if (brahmosSignal && item.confluence === "confirmed") item.kind = "APLUS_INFO";
    else if (brahmosSignal && top3) item.kind = "SECTOR";
    else if (brahmosSignal && item.confluence === "filtered") item.kind = "AMBER";
    else if (oneStarOnly && offsetOf(item) >= 15 && top3) item.kind = "S1_1STAR";
    if (!TAKE_KINDS.includes(item.kind)) continue;
    const key = item.symbol + "|" + dayOf(item);
    if (taken.has(key)) { item.take = false; item.skipReason = "Already in this stock"; continue; }
    if (against) {
      item.take = false;
      item.skipReason = "Sector against trade (" + sector.label + " " + (sector.change > 0 ? "+" : "") + sector.change.toFixed(2) + "% in trade direction)";
      continue;
    }
    // Half-size 1-star rows do not use up the day limit (backtest: letting them take slots blocked better later trades).
    const counts = item.kind !== "S1_1STAR";
    if (counts && takeCount >= maxTrades) { item.take = false; item.skipReason = "Day limit: " + maxTrades + " trades"; continue; }
    taken.add(key);
    if (counts) takeCount++;
    item.take = true;
    item.halfSize = item.kind === "S1_1STAR";
  }
  return { rows, agreements, takeCount, maxTrades };
}
