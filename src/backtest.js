// In-browser backtest of the live trade plan on Upstox 5-minute history.
// Same engine (evaluateBrahmos, evaluateS1, applyDayLimits) and same plan (applyPlan) as the live board.
import { evaluateBrahmos } from "./strategy.js";
import { evaluateS1, applyDayLimits } from "./s1.js";
import { applyPlan, TAKE_KINDS } from "./plan.js";

const DB_NAME = "brahmos-backtest";
const STORE = "five-minute";
let dbPromise;
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "instrumentKey" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}
async function dbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => reject(r.error);
  });
}
async function dbPut(item) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(STORE, "readwrite").objectStore(STORE).put(item);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

const istIso = (t) => new Date(Date.parse(t) + 330 * 60000).toISOString();
const dayOf = (t) => istIso(t).slice(0, 10);
const hhmm = (t) => istIso(t).slice(11, 16);
const expand = (rows) => rows.map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }));
function groupDays(bars) {
  const map = new Map();
  for (const bar of bars) {
    const d = dayOf(bar.t);
    if (!map.has(d)) map.set(d, []);
    map.get(d).push(bar);
  }
  return map;
}

// Exit simulation from the bar after the signal. Same-bar stop and target counts as stop (conservative).
// "B" = Brahmos plan (50% at T1, stop to entry, rest at T2). "S" = S1 plan (full quantity to T2). Square-off 15:10.
export function simulate(bars, startIdx, side, entry, stop, plan) {
  const d = side === "BUY" ? 1 : -1;
  const r = Math.abs(entry - stop);
  if (!(r > 0)) return null;
  let t1Hit = false;
  for (let j = startIdx; j < bars.length; j++) {
    const b = bars[j];
    const sl = plan === "B" && t1Hit ? entry : stop;
    if (d === 1 ? b.l <= sl : b.h >= sl) return { R: plan === "B" && t1Hit ? 0.5 : -1, t1Hit, exit: plan === "B" && t1Hit ? "T1 + BE" : "SL" };
    const fav = d === 1 ? (b.h - entry) / r : (entry - b.l) / r;
    if (fav >= 1) t1Hit = true;
    if (fav >= 2) return { R: plan === "B" ? 1.5 : 2, t1Hit, exit: "T2" };
    if (hhmm(b.t) >= "15:10") {
      const open = d * (b.c - entry) / r;
      return { R: plan === "B" && t1Hit ? 0.5 + 0.5 * open : open, t1Hit, exit: "15:10" };
    }
  }
  const last = bars[bars.length - 1];
  const open = d * (last.c - entry) / r;
  return { R: plan === "B" && t1Hit ? 0.5 + 0.5 * open : open, t1Hit, exit: "EOD" };
}

async function fetchFive(requestJSON, stock, months, today) {
  const cached = await dbGet(stock.instrumentKey);
  if (cached && cached.months >= months && cached.savedOn === today) return cached.candles;
  const result = await requestJSON("/api/backtest-history", {
    method: "POST", body: JSON.stringify({ instrumentKey: stock.instrumentKey, months })
  });
  await dbPut({ instrumentKey: stock.instrumentKey, months, savedOn: today, candles: result.candles });
  return result.candles;
}

export async function runBacktest({ stocks, benchmark, dailyByKey, months = 6, costPct = 0.06, warmDays = 21,
  requestJSON, today, onProgress = () => {}, concurrency = 2 }) {
  onProgress("Downloading NIFTY 5-minute history…", 1);
  const niftyBars = expand(await fetchFive(requestJSON, benchmark, months, today));
  const nDays = groupDays(niftyBars);
  const allDays = [...nDays.keys()].sort();
  const testDays = allDays.slice(warmDays).filter((d) => nDays.get(d).length >= 60);
  const byDay = new Map(testDays.map((d) => [d, []]));
  let done = 0;
  let failed = 0;
  const queue = [...stocks];
  const worker = async () => {
    while (queue.length) {
      const stock = queue.shift();
      const daily = dailyByKey.get(stock.instrumentKey);
      try {
        if (!daily?.length) throw new Error("no daily history");
        const bars = expand(await fetchFive(requestJSON, stock, months, today));
        evaluateStock(stock, bars, daily);
      } catch (error) {
        failed++;
      }
      done++;
      onProgress("Backtest: " + done + " / " + stocks.length + " stocks" + (failed ? " · " + failed + " skipped" : ""), 2 + 93 * done / stocks.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };

  function evaluateStock(stock, bars, daily) {
    const sDays = groupDays(bars);
    const keys = [...sDays.keys()].sort();
    for (const day of testDays) {
      const k = keys.indexOf(day);
      if (k < warmDays || sDays.get(day).length < 60) continue;
      const hist = keys.slice(k - warmDays, k).flatMap((x) => sDays.get(x));
      const cur = sDays.get(day);
      const now = new Date(Date.parse(day + "T10:00:00Z")); // 15:30 IST
      const nCur = nDays.get(day);
      const ni = allDays.indexOf(day);
      const nHist = allDays.slice(Math.max(0, ni - 3), ni).flatMap((x) => nDays.get(x));
      const brahmos = evaluateBrahmos({ symbol: stock.symbol, dailyBars: daily, historicalFiveMinute: hist, currentFiveMinute: cur, benchmarkBars: nCur, now });
      const s1 = evaluateS1({ symbol: stock.symbol, dailyBars: daily, historicalFiveMinute: hist, currentFiveMinute: cur,
        benchmarkBars: nCur, benchmarkHistory: nHist, now });
      // The end-of-day ARMED row is not a decision a live trader saw at that time; drop it.
      const entries = applyDayLimits([...brahmos, ...s1].filter((e) => e.status !== "ARMED"), cur);
      for (const e of entries) {
        if (!e.candleTime) continue;
        if (["SIGNAL", "CONFIRMS", "BLOCKED"].includes(e.status)) {
          const idx = cur.findIndex((b) => b.t === e.candleTime);
          if (idx < 0) continue;
          const sim = simulate(cur, idx + 1, e.side, e.entry, e.stop, e.strategy === "S1" ? "S" : "B");
          if (!sim) continue;
          e.btR = sim.R;
          e.btT1 = sim.t1Hit;
          e.btExit = sim.exit;
          e.btRiskPct = 100 * Math.abs(e.entry - e.stop) / e.entry;
          e.btNet = sim.R - costPct / e.btRiskPct;
        } else if (e.status !== "MASTER") continue;
        e.day = day;
        byDay.get(day).push(e);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  onProgress("Applying the trade plan…", 97);

  const taken = [];
  const groups = { EARLY: [], APLUS: [], OPEN: [], AMBER: [], BRAHMOS_ALL: [], S1_LATE: [] };
  const uncapped = [];
  for (const day of testDays) {
    const list = byDay.get(day);
    const plan = applyPlan(list.map((e) => ({ ...e })));
    for (const row of plan.rows) {
      if (!Number.isFinite(row.btR)) continue;
      if (row.take) taken.push(row);
      if (TAKE_KINDS.includes(row.kind)) groups[row.kind].push(row);
      if (row.kind === "AMBER") groups.AMBER.push(row);
      if (row.strategy === "BRAHMOS" && row.status === "SIGNAL") groups.BRAHMOS_ALL.push(row);
      if (row.strategy === "S1" && row.status !== "BLOCKED" && !row.kind) groups.S1_LATE.push(row);
    }
    const free = applyPlan(list.map((e) => ({ ...e })), { maxTrades: 99 });
    uncapped.push(...free.rows.filter((row) => row.take && Number.isFinite(row.btR)));
  }
  onProgress("Backtest finished.", 100);
  return { testDays, taken, groups, uncapped, stocks: stocks.length - failed, failed, months, costPct };
}

export function stats(rows, testDays) {
  if (!rows.length) return { n: 0 };
  const n = rows.length;
  const net = rows.reduce((s, r) => s + r.btNet, 0);
  const byDay = new Map(testDays.map((d) => [d, 0]));
  for (const r of rows) byDay.set(r.day, (byDay.get(r.day) || 0) + r.btNet);
  let eq = 0, peak = 0, dd = 0, losing = 0;
  for (const d of testDays) {
    const v = byDay.get(d) || 0;
    eq += v; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq);
    if (v < 0) losing++;
  }
  return {
    n, perDay: n / testDays.length,
    t1: 100 * rows.filter((r) => r.btT1).length / n,
    win: 100 * rows.filter((r) => r.btNet > 0).length / n,
    avg: net / n, total: net, maxDD: dd, losingDays: losing
  };
}

export function monthly(rows) {
  const map = new Map();
  for (const r of rows) {
    const m = r.day.slice(0, 7);
    if (!map.has(m)) map.set(m, []);
    map.get(m).push(r);
  }
  return [...map.entries()].sort().map(([month, list]) => ({
    month, n: list.length, t1: 100 * list.filter((r) => r.btT1).length / list.length,
    total: list.reduce((s, r) => s + r.btNet, 0)
  }));
}

export function toCSV(rows) {
  const head = ["day", "time", "symbol", "side", "strategy", "kind", "setup", "entry", "stop", "t1", "t2", "riskPct", "exit", "R", "netR"];
  const esc = (v) => (v == null ? "" : String(v).includes(",") ? '"' + String(v) + '"' : String(v));
  const lines = rows.map((r) => [r.day, r.time, r.symbol, r.side, r.strategy, r.kind, r.setup, r.entry?.toFixed(2), r.stop?.toFixed(2),
    r.t1?.toFixed(2), r.t2?.toFixed(2), r.btRiskPct?.toFixed(3), r.btExit, r.btR?.toFixed(3), r.btNet?.toFixed(3)].map(esc).join(","));
  return [head.join(","), ...lines].join("\n");
}
