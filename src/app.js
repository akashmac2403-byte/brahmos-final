import { evaluateBrahmos } from "./strategy.js";
import { evaluateS1, applyDayLimits } from "./s1.js";
import { applyPlan } from "./plan.js";
import { makeSectorRanker, prevCloseFromDaily } from "./sectors.js";
import { clearAll, getAllHistory, saveHistoryBatch } from "./store.js";
import { evaluateWatchlist } from "./watchlist.js";

const $ = (selector) => document.querySelector(selector);
const scanButton = $("#scan-button");
const progressText = $("#progress-text");
const progressBar = $("#progress-bar");
const toast = $("#toast");

let universe = [];
let benchmarkKey = "NSE_INDEX|Nifty 50";
let sectorList = []; // [{ id, symbol, instrumentKey }] resolved by /api/universe
let currentSectorData = null;
let scanBusy = false;
let autoTimer = null;
let lastScanAt = 0;
let historyLoadedAt = 0;
let toastTimer = null;
const IST = "Asia/Kolkata";

function istDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function marketIsOpen(date = new Date()) {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: IST, weekday: "short" }).format(date);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const minute = Number(values.hour) * 60 + Number(values.minute);
  return weekday !== "Sat" && weekday !== "Sun" && minute >= 555 && minute < 930;
}

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 5200);
}

function setProgress(message, percent) {
  progressText.textContent = message;
  if (typeof percent === "number") {
    progressBar.classList.remove("hidden");
    progressBar.style.setProperty("--progress", Math.max(3, Math.min(100, percent)) + "%");
  } else {
    progressBar.classList.add("hidden");
  }
}

async function requestJSON(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || data.error || "Request failed (" + response.status + ")");
    error.status = response.status;
    error.code = data.error;
    throw error;
  }
  return data;
}

async function loadUniverse(force = false) {
  $("#refresh-universe").disabled = true;
  setProgress("Loading active NSE F&O instruments…", 4);
  try {
    const result = await requestJSON("/api/universe");
    universe = result.stocks;
    benchmarkKey = result.benchmark || benchmarkKey;
    sectorList = Array.isArray(result.sectors) ? result.sectors : [];
    $("#universe-count").textContent = result.count.toLocaleString("en-IN");
    $("#universe-updated").textContent = "Instrument file refreshed " +
      new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: IST }).format(new Date(result.updatedAt));
    scanButton.disabled = !universe.length || scanBusy;
    await maybeLoadHistory(false);
    setProgress(marketIsOpen() ? "Ready. Scan after a 5-minute candle closes." : "Ready. Scan the latest completed trading session.", null);
    if (!marketIsOpen()) await scanNow();
  } catch (error) {
    showToast(error.message, true);
    setProgress(universe.length ? "F&O list loaded. Candle history paused; refresh to resume." : "Could not load the F&O list.", null);
  } finally {
    $("#refresh-universe").disabled = false;
  }
}

function batches(items, size) {
  const output = [];
  for (let i = 0; i < items.length; i += size) output.push(items.slice(i, i + size));
  return output;
}

async function runPool(items, limit, task) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await task(items[index], index);
    }
  });
  await Promise.all(workers);
}

async function maybeLoadHistory(force = false) {
  const cached = await getAllHistory();
  const cacheByKey = new Map(cached.map((item) => [item.instrumentKey, item]));
  const today = istDate();
  const needed = [...universe, { symbol: "NIFTY", instrumentKey: benchmarkKey }, ...sectorList].filter((stock) => {
    const item = cacheByKey.get(stock.instrumentKey);
    return force || !item || item.sessionDate !== today || Date.now() - item.savedAt > 20 * 60 * 60 * 1000;
  });
  if (!needed.length) return;
  const groups = batches(needed, 3);
  let completed = 0;
  setProgress("Loading daily setup and one-month 5-minute history…", 5);
  await runPool(groups, 2, async (group) => {
    const result = await requestJSON("/api/history", {
      method: "POST",
      body: JSON.stringify({ stocks: group })
    });
    const rows = result.results.map((row) => {
      if (row.error) throw new Error(row.error);
      return { ...row, sessionDate: today, savedAt: Date.now() };
    });
    await saveHistoryBatch(rows);
    completed += group.length;
    setProgress("Loading candle history: " + completed + " / " + needed.length + " stocks", 5 + 90 * completed / needed.length);
  });
  historyLoadedAt = Date.now();
}

function mergeBars(first, second) {
  const map = new Map();
  for (const bar of [...(first || []), ...(second || [])]) {
    if (bar?.t) map.set(new Date(bar.t).getTime(), bar);
  }
  return [...map.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

function price(value) {
  if (!Number.isFinite(value)) return "—";
  return "₹" + value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function setCell(row, value, className = "") {
  const cell = document.createElement("td");
  cell.textContent = value == null ? "—" : String(value);
  if (className) cell.className = className;
  row.appendChild(cell);
  return cell;
}

// Live reference tracking from the candles after the signal candle (not broker positions).
// Brahmos: 50% at T1, rest at T2, stop moves to entry after T1. S1: full quantity to T2.
function tradeState(item, bars) {
  const dir = item.side === "BUY" ? 1 : -1;
  const entry = item.entry;
  const risk = Math.abs(entry - item.stop);
  const start = Date.parse(item.candleTime);
  const out = { liveState: "OPEN", realizedR: null, pnlPct: NaN, pnlR: NaN };
  if (!(risk > 0) || !Number.isFinite(entry)) return out;
  if (Number.isFinite(item.ltp)) {
    out.pnlPct = dir * (item.ltp / entry - 1) * 100;
    out.pnlR = dir * (item.ltp - entry) / risk;
  }
  const isS1 = item.strategy === "S1";
  let t1Hit = false;
  for (const bar of bars) {
    if (Date.parse(bar.t) <= start) continue;
    const stop = t1Hit && !isS1 ? entry : item.stop;
    const stopHit = dir === 1 ? bar.l <= stop : bar.h >= stop;
    if (stopHit) {
      if (t1Hit && !isS1) { out.liveState = "T1 + BE EXIT"; out.realizedR = 0.5; }
      else { out.liveState = "SL HIT"; out.realizedR = -1; }
      return out;
    }
    if (!t1Hit && (dir === 1 ? bar.h >= item.t1 : bar.l <= item.t1)) {
      t1Hit = true;
      out.liveState = isS1 ? "T1 PASSED · HOLD" : "T1 HIT · 50% BOOKED";
    }
    if (dir === 1 ? bar.h >= item.t2 : bar.l <= item.t2) {
      out.liveState = "T2 HIT";
      out.realizedR = isS1 ? 2 : 1.5;
      return out;
    }
  }
  return out;
}

// Previous-day compression tag (info only): NR7 / NR4 / INSIDE day.
// Backtest Oct-Nov: v1.6 TAKE trades on such days averaged about +0.48R vs +0.25R on other days.
function dailyCompression(daily, today) {
  const prior = (daily || []).filter((bar) => istDate(new Date(bar.t)) < today);
  if (prior.length < 8) return "";
  const range = (bar) => bar.h - bar.l;
  const prev = prior.at(-1);
  const before = prior.at(-2);
  if (range(prev) <= Math.min(...prior.slice(-7).map(range))) return "NR7";
  if (range(prev) <= Math.min(...prior.slice(-4).map(range))) return "NR4";
  if (prev.h <= before.h && prev.l >= before.l) return "INSIDE";
  return "";
}

function pct(value) {
  if (!Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : "") + value.toFixed(2) + "%";
}

function signed(value, suffix) {
  if (!Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : "") + value.toFixed(2) + suffix;
}

function tone(value) {
  return !Number.isFinite(value) || Math.abs(value) < 1e-9 ? "numeric" : value > 0 ? "numeric pnl-up" : "numeric pnl-down";
}

function liveClass(state) {
  if (state === "T2 HIT" || state === "T1 + BE EXIT" || state.startsWith("T1")) return "badge live-good";
  if (state === "SL HIT") return "badge live-bad";
  return "badge live-open";
}

let lastRender = null;

// Browser notification + short beep for new TAKE rows (EARLY, A+, S1 OPEN) and ARMED rows (once per row per day).
function notifyNew(items) {
  if (!$("#alerts")?.checked) return;
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem("brahmosAlerts") || "{}"); } catch { seen = {}; }
  const today = istDate();
  if (seen.day !== today) seen = { day: today, keys: [] };
  const fresh = [];
  for (const item of items) {
    const kind = item.kind === "ARMED" ? "ARMED" : item.kind === "APLUS" ? "A+" : item.kind === "OPEN" ? "S1 OPEN" :
      item.kind === "SECTOR" ? "SECTOR" : item.kind === "S1_1STAR" ? "1★ SECTOR ½" : "EARLY";
    const key = [item.symbol, item.side, item.strategy, kind].join("|");
    if (seen.keys.includes(key)) continue;
    seen.keys.push(key);
    fresh.push(kind + " " + item.side + " " + item.symbol + (item.status === "ARMED" ? " · trigger " + price(item.entry) : " @ " + price(item.entry)));
  }
  try { localStorage.setItem("brahmosAlerts", JSON.stringify(seen)); } catch {}
  if (!fresh.length) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880; gain.gain.value = 0.08;
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.35);
  } catch {}
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("Brahmos scanner", { body: fresh.slice(0, 4).join("\n") + (fresh.length > 4 ? "\n+" + (fresh.length - 4) + " more" : "") });
  }
  showToast(fresh.slice(0, 3).join(" · "));
}

let lastWatch = [];
function renderWatchlist(rows) {
  lastWatch = rows;
  const ranker = makeSectorRanker(currentSectorData || {});
  const cutoff = $("#watch-window")?.value || "09:45";
  const body = $("#watch-body");
  body.replaceChildren();
  const list = rows.map((item) => ({ ...item, hits: item.hits.filter((hit) => cutoff === "ALL" || hit.time <= cutoff) }))
    .filter((item) => item.hits.length)
    .map((item) => ({ ...item, first: item.hits[0],
      secAt: ranker(item.symbol, "BUY", item.hits[0].candleTime),
      secNow: ranker(item.symbol, "BUY", item.lastCandleTime) }))
    .sort((a, b) => a.first.time.localeCompare(b.first.time) || (a.secAt?.rank ?? 99) - (b.secAt?.rank ?? 99));
  const secTxt = (sec) => sec ? "#" + sec.rank + " / " + sec.of + "  (" + (sec.change > 0 ? "+" : "") + sec.change.toFixed(2) + "%)" : "—";
  const secCls = (sec) => !sec ? "" : sec.change <= 0 ? "sector sector-against" : sec.rank <= 5 ? "sector sector-top" : "sector";
  for (const item of list) {
    const row = document.createElement("tr");
    if (item.signals.length) row.classList.add("row-watch-signal");
    setCell(row, item.symbol, "symbol");
    setCell(row, item.secAt?.label || item.secNow?.label || "—", "sector");
    const at = setCell(row, secTxt(item.secAt), secCls(item.secAt));
    at.title = "Sector rank among gaining sectors at the first scan candle (1 = top gainer).";
    setCell(row, secTxt(item.secNow), secCls(item.secNow));
    setCell(row, item.first.time);
    const times = setCell(row, item.hits.map((hit) => hit.time).join(" · "));
    times.title = "Every closed 5-minute candle that passed all 6 rules (Chartink time = candle start).";
    setCell(row, signed(item.first.chg, "%"), tone(item.first.chg));
    setCell(row, item.first.volX.toFixed(1) + "x");
    setCell(row, price(item.ltp));
    setCell(row, signed(item.chgNow, "%"), tone(item.chgNow));
    const sig = item.signals.map((e) => (e.strategy || "BRAHMOS") + " " + e.time).join(", ");
    setCell(row, sig || "—", sig ? "positive" : "muted");
    body.appendChild(row);
  }
  $("#watch-meta").textContent = list.length + " stocks · " + list.filter((item) => item.signals.length).length + " with a BUY signal";
  $("#watch-table").classList.toggle("hidden", list.length === 0);
  $("#watch-empty").classList.toggle("hidden", list.length > 0);
}

function renderResults(results, fetchedAt, failedCount) {
  lastRender = { results, fetchedAt, failedCount };
  const showAll = $("#show-all")?.checked;
  const ranker = makeSectorRanker(currentSectorData || {});
  const { rows, agreements, takeCount, maxTrades: MAX_TRADES } = applyPlan(results, {
    sectorOf: (row) => ranker(row.symbol, row.side, row.candleTime)
  });
  const sectorText = (item) => item.sector ? item.sector.label + " #" + item.sector.rank + " " +
    (item.sector.change > 0 ? "+" : "") + item.sector.change.toFixed(2) + "%" : "—";
  const body = $("#signals-body");
  const blockedBody = $("#blocked-body");
  body.replaceChildren();
  blockedBody.replaceChildren();
  const inView = (item) => showAll || ["EARLY", "APLUS", "OPEN", "SECTOR", "S1_1STAR", "ARMED", "APLUS_INFO"].includes(item.kind);
  const active = rows.filter((item) => (item.status !== "BLOCKED" || item.kind === "S1_1STAR") && item.kind !== "AMBER" && inView(item));
  const blocked = rows.filter((item) => (item.status === "BLOCKED" && item.kind !== "S1_1STAR" && (showAll || item.confluence)) || item.kind === "AMBER");
  for (const item of blocked) if (item.kind === "AMBER") {
    item.reasons = ["S1 was filtered and the sector is not top-3. Backtest: amber rows +0.12R a trade; with sector top-3 they become 🏭 SECTOR rows."];
  }
  const alertKeys = [];
  for (const item of active) {
    const row = document.createElement("tr");
    if (item.confluence) row.classList.add("confluence-" + item.confluence);
    const sideClass = item.side === "BUY" ? "positive" : "negative";
    setCell(row, item.side, "side " + sideClass);
    setCell(row, item.symbol, "symbol");
    setCell(row, item.strategy || "BRAHMOS");
    if (item.status === "ARMED") row.classList.add("row-armed");
    if (item.kind === "EARLY") row.classList.add("confluence-early");
    if (item.kind === "OPEN") row.classList.add("row-open");
    if (item.kind === "SECTOR" || item.kind === "S1_1STAR") row.classList.add("row-sector");
    if (item.take === false || item.kind === "APLUS_INFO") row.classList.add("row-info");
    const takeText = item.take ? " · TAKE" : item.take === false ? " · SKIP" : "";
    const tag = item.kind === "ARMED" ? "⏳ S1 ARMED · " + (item.side === "BUY" ? "ABOVE " : "BELOW ") + price(item.entry) :
      item.kind === "EARLY" ? (item.confluence === "confirmed" ? "⚡ EARLY → ★ A+ · HOLD RUNNER" : "⚡ EARLY" + takeText) :
      item.kind === "APLUS" ? (item.skipReason === "Already in this stock" ? "★ A+ CONFIRMS · HOLD RUNNER" : "★ A+ BRAHMOS + S1" + takeText) :
      item.kind === "OPEN" ? "🚀 S1 OPEN · 09:25" + takeText :
      item.kind === "SECTOR" ? "🏭 SECTOR TOP-3 · BRAHMOS" + takeText :
      item.kind === "S1_1STAR" ? "🏭 1★ S1 + SECTOR · ½ SIZE" + takeText :
      item.kind === "APLUS_INFO" ? "★ A+ · ENTRY ON S1 ROW" :
      item.confluence === "filtered" ? "⚠ S1 FILTERED" :
      Number.isFinite(item.armedPending) ? "⏳ S1 PENDING · " + price(item.armedPending) : "—";
    const tagClass = item.kind === "ARMED" ? "agreement agreement-armed" : item.kind === "EARLY" ? "agreement agreement-early" :
      item.kind === "OPEN" ? "agreement agreement-open" :
      item.kind === "SECTOR" || item.kind === "S1_1STAR" ? "agreement agreement-sector" : item.confluence ? "agreement agreement-" + item.confluence : "";
    const agreement = setCell(row, tag, tagClass);
    agreement.title =
      item.kind === "EARLY" ? "Brahmos signal while a same-side 2-star S1 master had already closed. Backtest (212 stocks, 39 sessions): 68% T1, about +0.27R a trade after costs. Plan: 50% at T1, stop to entry, rest at T2." :
      item.kind === "APLUS" ? "S1 confirmed a Brahmos signal on this stock. Backtest: S1 row of a Brahmos + S1 pair = 67% T1, about +0.69R a trade. Plan: full quantity to T2." :
      item.kind === "OPEN" ? "S1 signal on the 09:25 candle: the 09:15 candle closed across YH / 52-week high with volume. Backtest: 57% T1, 60% win, about +0.46R a trade, positive in every half-month. Plan: full quantity to T2." :
      item.kind === "SECTOR" ? "Brahmos signal without an S1 confirmation (or with a filtered S1) whose sector index is top-3 in the trade direction. Backtest Oct-Nov: 47 trades, 70% T1, about +0.44R a trade. Plan: 50% at T1, stop to entry, rest at T2." :
      item.kind === "S1_1STAR" ? "S1 blocked only because the master candle had 1 star, after 09:25, sector top-3. Backtest Oct-Nov: about +0.20R a trade and a deeper drawdown, so quantity is halved. Plan: full (half-size) quantity to T2." :
      item.kind === "APLUS_INFO" ? "Brahmos + S1 agree, but the Brahmos candle was not EARLY. Take the S1 row instead; this row is for reference." :
      item.kind === "ARMED" ? (item.reasons || []).join("; ") + ". Brahmos already signalled this side. Buy-stop at the trigger: 20 fills in the backtest, 65% T1." : "";
    if (item.take === false) agreement.title = item.skipReason + ". " + agreement.title;
    const setupCell = setCell(row, item.setup + (item.compress ? " · 📦 " + item.compress : ""));
    if (item.compress) setupCell.title = "Previous day was " + item.compress + " (daily compression). Backtest: TAKE trades on such days averaged about +0.48R vs +0.25R. Info only, not a filter.";
    const secCell = setCell(row, sectorText(item), item.sector ? (item.sector.change > 0 ? (item.sector.rank <= 3 ? "sector sector-top" : "sector") : "sector sector-against") : "sector");
    secCell.title = item.sector ? "Sector index move vs previous close, in the trade direction, at this candle. Rank " + item.sector.rank + " of " + item.sector.of + " sectors." : "No sector data for this stock.";
    setCell(row, item.time);
    setCell(row, price(item.entry));
    setCell(row, price(item.stop));
    setCell(row, price(item.t1));
    setCell(row, price(item.t2));
    setCell(row, price(item.ltp), "numeric ltp");
    setCell(row, pct(item.pnlPct), tone(item.pnlPct));
    const closed = Number.isFinite(item.realizedR);
    const rValue = closed ? item.realizedR : item.pnlR;
    const rCell = setCell(row, signed(rValue, "R") + (closed ? " ✓" : ""), tone(rValue));
    rCell.title = closed ? "Booked as per plan: " + signed(item.realizedR, "R") + ". Price now vs entry: " + signed(item.pnlR, "R") + "." : "Open: current price vs entry.";
    const live = setCell(row, item.status === "ARMED" ? "WAITING" : item.liveState || "OPEN", item.status === "ARMED" ? "badge live-open" : liveClass(item.liveState || "OPEN"));
    live.title = item.strategy === "S1" ? "S1 plan: full quantity to T2." : "Brahmos plan: 50% at T1, stop to entry, rest at T2.";
    setCell(row, Number.isFinite(item.rvol) ? item.rvol.toFixed(2) + "x" : "—", "numeric");
    setCell(row, item.strategy === "S1" ? (item.stars + " ★") :
      Number.isFinite(item.score) ? Math.round(item.score) + " / 100" : "—", "numeric");
    setCell(row, item.take ? (Number.isFinite(item.quantity) ? (item.halfSize ? Math.floor(item.quantity / 2) : item.quantity) : "—") : item.kind === "ARMED" ? (Number.isFinite(item.quantity) ? item.quantity : "—") : "no add", "numeric");
    const statusText = item.take ? "TAKE" : item.kind === "ARMED" ? "ARMED" : item.take === false ? "SKIP" : item.kind === "APLUS_INFO" ? "INFO" : item.status;
    const statusCell = setCell(row, statusText, item.take ? "badge badge-good" : "badge badge-muted");
    if (item.reasons?.length) statusCell.title = item.reasons.join("; ");
    if (item.take === false) statusCell.title = item.skipReason;
    body.appendChild(row);
    if (item.take || item.kind === "ARMED") alertKeys.push(item);
  }
  for (const item of blocked) {
    const row = document.createElement("tr");
    if (item.confluence) row.classList.add("confluence-" + item.confluence);
    setCell(row, item.side, "side " + (item.side === "BUY" ? "positive" : "negative"));
    setCell(row, item.symbol, "symbol");
    setCell(row, item.strategy || "BRAHMOS");
    setCell(row, item.setup);
    setCell(row, sectorText(item), "sector");
    setCell(row, item.time);
    setCell(row, price(item.entry));
    setCell(row, price(item.stop));
    setCell(row, price(item.ltp), "numeric ltp");
    setCell(row, pct(item.pnlPct), tone(item.pnlPct));
    const whatIf = setCell(row, item.liveState || "OPEN", liveClass(item.liveState || "OPEN"));
    whatIf.title = "What would have happened if taken (reference only).";
    setCell(row, item.strategy === "S1" ? (item.stars + " ★") :
      Number.isFinite(item.score) ? Math.round(item.score) + " / 100" : "—", "numeric");
    setCell(row, (item.reasons || []).join("; ") || "—", "reason");
    blockedBody.appendChild(row);
  }
  const closedR = active.filter((item) => item.take && Number.isFinite(item.realizedR));
  const openR = active.filter((item) => item.take && item.realizedR == null && Number.isFinite(item.pnlR));
  const weight = (item) => item.halfSize ? 0.5 : 1;
  const netR = closedR.reduce((sum, item) => sum + weight(item) * item.realizedR, 0) + openR.reduce((sum, item) => sum + weight(item) * item.pnlR, 0);
  const netEl = $("#net-r");
  netEl.textContent = (active.length ? signed(netR, "R") : "—");
  netEl.className = active.length ? (netR >= 0 ? "positive" : "negative") : "";
  $("#net-caption").textContent = closedR.length + " closed · " + openR.length + " open (at current price)";
  notifyNew(alertKeys);
  $("#blocked-meta").textContent = blocked.length ? blocked.length + " blocked setups · hover a row for detail" : "No blocked setups in this scan.";
  $("#blocked-table").classList.toggle("hidden", blocked.length === 0);
  $("#blocked-empty").classList.toggle("hidden", blocked.length > 0);
  const buys = active.filter((item) => item.side === "BUY" && item.take).length;
  const sells = active.filter((item) => item.side === "SELL" && item.take).length;
  $("#buy-count").textContent = buys;
  $("#sell-count").textContent = sells;
  $("#last-scan").textContent = new Intl.DateTimeFormat("en-IN", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: IST
  }).format(new Date(fetchedAt));
  $("#scan-caption").textContent = rows.length + " entry candidates · " + failedCount + " candles unavailable";
  $("#results-meta").textContent = active.length
    ? (showAll ? "All signals · " : "Trade plan only · ") + takeCount + " of " + MAX_TRADES + " trades used · " + agreements.confirmed + " Brahmos + S1 pairs · " + agreements.filtered + " S1 filtered (watch only). Hover a tag for the backtest."
    : "No entry signals in the current session.";
  $("#empty-state").classList.toggle("hidden", active.length > 0);
  if (active.length === 0) {
    $("#empty-state").querySelector("strong").textContent = showAll ? "No Brahmos FINAL or S1 signals" : "No trade-plan signal yet";
    $("#empty-state").querySelector("p").textContent = showAll ? "No confirmed entries passed the strategy conditions in this scan." :
      "Rows appear for ⚡ EARLY, ★ A+ (Brahmos + S1), 🚀 S1 OPEN (09:25) and 🏭 SECTOR top-3. Turn on Show all signals to see every entry.";
  }
  $("#signals-table").classList.toggle("hidden", active.length === 0);
}

function historicalResponse(cacheByKey) {
  const nifty = cacheByKey.get(benchmarkKey)?.fiveMinute || [];
  const last = nifty.at(-1);
  if (!last) throw new Error("No completed NIFTY trading session in cached history.");
  const session = istDate(new Date(last.t));
  const sessionBars = (bars) => (bars || []).filter((bar) => istDate(new Date(bar.t)) === session);
  return {
    session,
    evaluationNow: new Date(Date.parse(last.t) + 6 * 60 * 1000),
    benchmark: sessionBars(nifty),
    sectors: Object.fromEntries(sectorList.map((sec) => [sec.instrumentKey, sessionBars(cacheByKey.get(sec.instrumentKey)?.fiveMinute)])),
    results: universe.map((stock) => ({
      symbol: stock.symbol,
      instrumentKey: stock.instrumentKey,
      candles: sessionBars(cacheByKey.get(stock.instrumentKey)?.fiveMinute)
    })),
    fetchedAt: new Date().toISOString(), failedCount: 0
  };
}

async function scanNow() {
  if (scanBusy || !universe.length) return;
  const live = marketIsOpen();
  const warmingUp = historyLoadedAt && Date.now() - historyLoadedAt < 30 * 60 * 1000;
  const cooldown = warmingUp ? 9.5 * 60 * 1000 : 4.5 * 60 * 1000;
  if (live && lastScanAt && Date.now() - lastScanAt < cooldown) {
    showToast("Next scan available in " + Math.ceil((cooldown - (Date.now() - lastScanAt)) / 60000) + " minute(s).");
    return;
  }
  scanBusy = true;
  lastScanAt = Date.now();
  scanButton.disabled = true;
  try {
    await maybeLoadHistory(false);
    const history = await getAllHistory();
    const cacheByKey = new Map(history.map((item) => [item.instrumentKey, item]));
    let response;
    if (live) {
      setProgress("Fetching the current 5-minute candles for " + universe.length + " stocks…", 5);
      const groups = batches(universe, 50);
      const scanResponses = new Array(groups.length);
      await runPool(groups.map((stocks, index) => ({ stocks, index })), 2, async (group) => {
        scanResponses[group.index] = await requestJSON("/api/intraday", {
          method: "POST",
          body: JSON.stringify({ stocks: group.stocks, benchmarkKey, includeBenchmark: group.index === 0,
            sectorKeys: group.index === 0 ? sectorList.map((sec) => sec.instrumentKey) : [] })
        });
      });
      response = {
        results: scanResponses.flatMap((item) => item.results),
        benchmark: scanResponses.find((item) => item.benchmark?.length)?.benchmark || [],
        sectors: scanResponses.find((item) => item.sectors && Object.keys(item.sectors).length)?.sectors || {},
        fetchedAt: scanResponses.map((item) => item.fetchedAt).sort().at(-1),
        failedCount: scanResponses.reduce((sum, item) => sum + (item.failedCount || 0), 0)
      };
      if (!response.benchmark.length) response = historicalResponse(cacheByKey);
    } else response = historicalResponse(cacheByKey);
    const niftyCache = cacheByKey.get(benchmarkKey);
    // Sector data for this session: today's bars + previous close from cached daily history.
    {
      const sessionDay = response.session || istDate(response.evaluationNow || new Date(response.fetchedAt));
      currentSectorData = {};
      for (const sec of sectorList) {
        const cache = cacheByKey.get(sec.instrumentKey);
        const bars = mergeBars([], (response.sectors || {})[sec.instrumentKey] || [])
          .filter((bar) => istDate(new Date(bar.t)) === sessionDay);
        let prevClose = prevCloseFromDaily(cache?.daily, sessionDay);
        if (!(prevClose > 0)) prevClose = (cache?.fiveMinute || []).filter((bar) => istDate(new Date(bar.t)) < sessionDay).at(-1)?.c;
        if (bars.length && prevClose > 0) currentSectorData[sec.id] = { prevClose, bars };
      }
    }
    const now = response.evaluationNow || new Date(response.fetchedAt);
    $("#session-label").textContent = response.session ? "LAST TRADING SESSION · " + response.session : "CURRENT SESSION · " + istDate(now);
    const completed = response.results.filter((row) => row.candles && !row.error);
    const evaluated = [];
    const watchRows = [];
    for (let index = 0; index < completed.length; index++) {
      const row = completed[index];
      const cache = cacheByKey.get(row.instrumentKey);
      if (!cache) continue;
      const updatedFiveMinute = mergeBars(cache.fiveMinute, row.candles);
      const evaluation = evaluateBrahmos({
        symbol: row.symbol,
        dailyBars: cache.daily,
        historicalFiveMinute: cache.fiveMinute,
        currentFiveMinute: row.candles,
        benchmarkBars: response.benchmark,
        now
      });
      const s1 = evaluateS1({
        symbol: row.symbol,
        dailyBars: cache.daily,
        historicalFiveMinute: cache.fiveMinute,
        currentFiveMinute: row.candles,
        benchmarkBars: response.benchmark,
        benchmarkHistory: niftyCache?.fiveMinute || [],
        now
      });
      const entries = applyDayLimits([...evaluation, ...s1], row.candles);
      const watch = evaluateWatchlist({ dailyBars: cache.daily, historicalFiveMinute: cache.fiveMinute,
        currentFiveMinute: row.candles, now });
      if (watch?.hits.length) watchRows.push({ symbol: row.symbol, ...watch,
        signals: entries.filter((e) => e.side === "BUY" && e.candleTime && !["MASTER", "ARMED"].includes(e.status)) });
      const sessionNow = mergeBars([], row.candles);
      const ltp = sessionNow.at(-1)?.c;
      const compress = dailyCompression(cache.daily, istDate(now));
      for (const entry of entries) {
        if (!entry.candleTime) continue;
        entry.ltp = ltp;
        entry.compress = compress;
        if (entry.status === "MASTER" || entry.status === "ARMED") continue;
        Object.assign(entry, tradeState(entry, sessionNow));
      }
      evaluated.push(...entries);
      if (updatedFiveMinute.length !== cache.fiveMinute.length) {
        cache.fiveMinute = updatedFiveMinute;
        await saveHistoryBatch([cache]);
      }
      if (index % 2 === 0) {
        setProgress("Evaluating signals: " + (index + 1) + " / " + completed.length, 10 + 88 * (index + 1) / completed.length);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    const failedCount = response.failedCount || response.results.filter((row) => row.error).length;
    renderWatchlist(watchRows);
    renderResults(evaluated, response.fetchedAt, failedCount);
    setProgress(response.session ? "Last trading session " + response.session + " scanned from cached candles." :
      "Scan complete. Next scan after the next 5-minute close.", null);
    if (failedCount) showToast(failedCount + " symbols did not return candle data.", true);
  } catch (error) {
    if (error.code === "UPSTOX_TOKEN_EXPIRED" || error.code === "UPSTOX_LOGIN_REQUIRED") {
      stopAutoScan();
      $("#connect-upstox").classList.remove("hidden");
      $("#disconnect-upstox").classList.add("hidden");
      showToast("Upstox login expired. Click Connect Upstox to sign in again.", true);
    } else if (error.code === "UPSTOX_RATE_LIMIT") {
      setProgress("Upstox quota is busy. Cached history is saved; refresh later to resume.", null);
      showToast("Upstox user quota reached. Wait for its rolling window, then refresh F&O list.", true);
    } else {
      setProgress("Scan could not finish.", null);
      showToast(error.message, true);
    }
  } finally {
    scanBusy = false;
    scanButton.disabled = !universe.length;
  }
}

function scheduleAutoScan() {
  clearTimeout(autoTimer);
  if (!$("#auto-scan").checked) return;
  if (!marketIsOpen()) {
    const untilFirst = msUntilFirstScan();
    if (untilFirst > 0) {
      autoTimer = setTimeout(async () => {
        if ($("#auto-scan").checked) await scanNow();
        scheduleAutoScan();
      }, untilFirst);
    }
    return;
  }
  const interval = historyLoadedAt && Date.now() - historyLoadedAt < 30 * 60 * 1000 ? 10 * 60 * 1000 : 5 * 60 * 1000;
  const delay = interval - (Date.now() % interval) + 1800;
  autoTimer = setTimeout(async () => {
    if ($("#auto-scan").checked) await scanNow();
    scheduleAutoScan();
  }, delay);
}

// Before 09:20 IST on a weekday: ms until 09:20:02 (first closed 5-minute candle), else 0.
function msUntilFirstScan(date = new Date()) {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: IST, weekday: "short" }).format(date);
  if (weekday === "Sat" || weekday === "Sun") return 0;
  const ist = new Date(date.getTime() + 330 * 60000);
  const secs = ist.getUTCHours() * 3600 + ist.getUTCMinutes() * 60 + ist.getUTCSeconds();
  const target = 9 * 3600 + 20 * 60 + 2;
  return secs < target ? (target - secs) * 1000 : 0;
}

function stopAutoScan() {
  clearTimeout(autoTimer);
  autoTimer = null;
  $("#auto-scan").checked = false;
}

scanButton.addEventListener("click", scanNow);
$("#alerts").addEventListener("change", async () => {
  if ($("#alerts").checked && "Notification" in window && Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch {}
  }
  try { localStorage.setItem("brahmosAlertsOn", $("#alerts").checked ? "1" : "0"); } catch {}
});
try { if (localStorage.getItem("brahmosAlertsOn") === "1") $("#alerts").checked = true; } catch {}
$("#watch-window").addEventListener("change", () => {
  try { localStorage.setItem("brahmosWatchWindow", $("#watch-window").value); } catch {}
  renderWatchlist(lastWatch);
});
try { const saved = localStorage.getItem("brahmosWatchWindow"); if (saved) $("#watch-window").value = saved; } catch {}
$("#show-all").addEventListener("change", () => {
  if (lastRender) renderResults(lastRender.results, lastRender.fetchedAt, lastRender.failedCount);
});
$("#auto-scan").addEventListener("change", () => {
  if ($("#auto-scan").checked) {
    showToast("Auto scan is aligned to 5-minute candle closes.");
    scheduleAutoScan();
  } else {
    stopAutoScan();
  }
});
$("#refresh-universe").addEventListener("click", () => loadUniverse(true));
$("#clear-cache").addEventListener("click", async () => {
  await clearAll();
  showToast("Local candle history cleared. It will reload on the next scan.");
});

function updateMarketState() {
  const now = new Date();
  const marketOpen = marketIsOpen(now);
  const element = $("#market-state");
  element.innerHTML = marketOpen ? "<i></i> NSE session" : "<i></i> Market closed";
  element.classList.toggle("offline", !marketOpen);
}

$("#market-state").addEventListener("click", updateMarketState);
setInterval(updateMarketState, 60000);

updateMarketState();
requestJSON("/api/auth-status").then((status) => {
  if (!status.configured) {
    setProgress("Set the three Upstox OAuth variables in Render Environment.", null);
    showToast("Set UPSTOX_API_KEY, UPSTOX_API_SECRET and UPSTOX_REDIRECT_URL in Render.", true);
    return;
  }
  if (!status.connected) {
    setProgress("Click Connect Upstox to sign in.", null);
    return;
  }
  $("#connect-upstox").classList.add("hidden");
  $("#disconnect-upstox").classList.remove("hidden");
  return loadUniverse();
}).catch((error) => showToast(error.message, true));
