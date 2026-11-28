import { evaluateBrahmos } from "./strategy.js";
import { evaluateS1, applyDayLimits } from "./s1.js";
import { annotateConfluence } from "./confluence.js";
import { clearAll, getAllHistory, saveHistoryBatch } from "./store.js";

const $ = (selector) => document.querySelector(selector);
const scanButton = $("#scan-button");
const progressText = $("#progress-text");
const progressBar = $("#progress-bar");
const toast = $("#toast");

let universe = [];
let benchmarkKey = "NSE_INDEX|Nifty 50";
let scanBusy = false;
let autoTimer = null;
let lastScanAt = 0;
let historyLoadedAt = 0;
let toastTimer = null;
let lastRows = [];
let latestQuotes = {};
let fallbackPrices = new Map();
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
  const needed = [...universe, { symbol: "NIFTY", instrumentKey: benchmarkKey }].filter((stock) => {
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

function beforeTen(item) {
  const time = String(item.time || "");
  return /^\d{2}:\d{2}$/.test(time) && time < "10:00";
}

function quoteTime(timestamp) {
  if (!timestamp) return "time unavailable";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "time unavailable" :
    new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(date) + " IST";
}

function setPriceCells(row, value, timestamp, fallback = false) {
  const valid = Number.isFinite(value) && value > 0 && Number.isFinite(row.entry) && row.entry > 0;
  row.priceCell.textContent = valid ? price(value) + (fallback ? " †" : "") : "—";
  row.priceCell.title = valid ? (fallback ? "Cached session close: " : "Upstox quote: ") + quoteTime(timestamp) : "Price unavailable";
  const pct = valid ? (value / row.entry - 1) * (row.side === "SELL" ? -100 : 100) : NaN;
  row.moveCell.textContent = Number.isFinite(pct) ? (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%" : "—";
  row.moveCell.className = "numeric " + (Number.isFinite(pct) ? pct >= 0 ? "positive" : "negative" : "");
  row.moveCell.title = (fallback ? "Based on cached session close. " : "Based on Upstox last traded price. ") +
    (row.status === "BLOCKED" ? "Hypothetical only: entry blocked." : "Movement from entry before charges, not booked P&L.");
}

function showFallback(rows) {
  let count = 0;
  for (const row of rows) {
    const bar = fallbackPrices.get(row.instrumentKey);
    if (bar) { setPriceCells(row, bar.c, bar.t, true); count++; }
  }
  return count;
}

async function refreshPrices(rows) {
  const keys = [...new Set(rows.map((row) => row.instrumentKey).filter(Boolean))];
  if (!keys.length) { $("#quote-note").textContent = "No pre-10:00 candidates to quote."; return; }
  $("#quote-note").textContent = "Loading latest Upstox prices…";
  try {
    const response = await requestJSON("/api/quotes", {
      method: "POST", body: JSON.stringify({ instrumentKeys: keys })
    });
    latestQuotes = response.quotes || {};
    for (const row of rows) {
      const quote = latestQuotes[row.instrumentKey];
      const value = Number(quote?.lastPrice);
      if (Number.isFinite(value) && value > 0) setPriceCells(row, value, quote.timestamp);
      else {
        const bar = fallbackPrices.get(row.instrumentKey);
        if (bar) setPriceCells(row, bar.c, bar.t, true);
      }
    }
    const times = Object.values(latestQuotes).map((q) => Date.parse(q.timestamp)).filter(Number.isFinite);
    const newest = times.length ? new Date(Math.max(...times)).toISOString() : null;
    const missing = rows.filter((row) => !latestQuotes[row.instrumentKey]);
    $("#quote-note").textContent = "Upstox last traded price" + (newest ? " · latest quote " + quoteTime(newest) : " · quote time unavailable") +
      (missing.length ? " · † cached session close for " + missing.length + " missing quotes." : ".") +
      " On holidays prices may be from the previous session. MOVE % is hypothetical for BLOCKED rows; no fees or exit rules included.";
  } catch (error) {
    const count = showFallback(rows);
    const expired = error.code === "UPSTOX_TOKEN_EXPIRED" || error.code === "UPSTOX_LOGIN_REQUIRED" || /invalid token/i.test(error.message);
    if (expired) {
      stopAutoScan();
      $("#connect-upstox").classList.remove("hidden");
      $("#connect-upstox").textContent = "Reconnect Upstox";
      $("#disconnect-upstox").classList.add("hidden");
    }
    $("#quote-note").textContent = (expired ? "Upstox token invalid or expired. Click Reconnect Upstox for the latest price. " :
      "Quote unavailable: " + error.message + ". ") +
      (count ? "† Showing cached last-session candle close (" + count + " stocks), not current price; MOVE % is based on that close." : "No cached session close available.");
  }
}

function renderResults(results, fetchedAt, failedCount) {
  const rows = results.filter((item) => ["SIGNAL", "BLOCKED", "CONFIRMS"].includes(item.status) && beforeTen(item));
  lastRows = rows;
  const agreements = annotateConfluence(rows);
  const body = $("#signals-body");
  body.replaceChildren();
  rows.sort((a, b) => Date.parse(a.candleTime) - Date.parse(b.candleTime));
  for (const item of rows) {
    const row = document.createElement("tr");
    if (item.confluence) row.classList.add("confluence-" + item.confluence);
    const sideClass = item.side === "BUY" ? "positive" : "negative";
    setCell(row, item.side, "side " + sideClass);
    setCell(row, item.symbol, "symbol");
    setCell(row, item.strategy || "BRAHMOS");
    const agreement = setCell(row, item.confluence === "confirmed" ? "★ BRAHMOS + S1" :
      item.confluence === "filtered" ? "S1 FILTERED" : "—", item.confluence ? "agreement agreement-" + item.confluence : "");
    if (item.confluence === "filtered") agreement.title = "Both setups fired, but S1 did not pass its filters or day limit.";
    setCell(row, item.setup);
    setCell(row, item.time);
    setCell(row, price(item.entry));
    item.priceCell = setCell(row, "—", "numeric");
    item.moveCell = setCell(row, "—", "numeric");
    setCell(row, price(item.stop));
    setCell(row, price(item.t1));
    setCell(row, price(item.t2));
    setCell(row, Number.isFinite(item.rvol) ? item.rvol.toFixed(2) + "x" : "—", "numeric");
    setCell(row, item.strategy === "S1" ? (item.stars + " ★") :
      Number.isFinite(item.score) ? Math.round(item.score) + " / 100" : "—", "numeric");
    setCell(row, Number.isFinite(item.quantity) ? item.quantity : "—", "numeric");
    const statusCell = setCell(row, item.status, item.status === "SIGNAL" ? "badge badge-good" : "badge badge-muted");
    if (item.reasons?.length) {
      statusCell.title = item.reasons.join("; ");
      if (item.status === "BLOCKED") {
        const detail = document.createElement("small");
        detail.className = "blocked-reason";
        detail.textContent = item.reasons.join("; ");
        statusCell.appendChild(detail);
      }
    }
    body.appendChild(row);
  }
  const buys = rows.filter((item) => item.side === "BUY" && item.status === "SIGNAL").length;
  const sells = rows.filter((item) => item.side === "SELL" && item.status === "SIGNAL").length;
  $("#buy-count").textContent = buys;
  $("#sell-count").textContent = sells;
  $("#last-scan").textContent = new Intl.DateTimeFormat("en-IN", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: IST
  }).format(new Date(fetchedAt));
  $("#scan-caption").textContent = rows.length + " entry candidates · " + failedCount + " candles unavailable";
  $("#results-meta").textContent = rows.length
    ? rows.length + " candidates · " + agreements.confirmed + " confirmed Brahmos + S1 · " + agreements.filtered + " S1 filtered. Hover status for details."
    : "No entry candidates before 10:00 AM IST in this session.";
  $("#empty-state").classList.toggle("hidden", rows.length > 0);
  if (rows.length === 0) {
    $("#empty-state").querySelector("strong").textContent = "No candidates before 10:00 AM";
    $("#empty-state").querySelector("p").textContent = "The board displays only signals from 09:15 through 09:59 IST.";
  }
  $("#signals-table").classList.toggle("hidden", rows.length === 0);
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
          body: JSON.stringify({ stocks: group.stocks, benchmarkKey, includeBenchmark: group.index === 0 })
        });
      });
      response = {
        results: scanResponses.flatMap((item) => item.results),
        benchmark: scanResponses.find((item) => item.benchmark?.length)?.benchmark || [],
        fetchedAt: scanResponses.map((item) => item.fetchedAt).sort().at(-1),
        failedCount: scanResponses.reduce((sum, item) => sum + (item.failedCount || 0), 0)
      };
      if (!response.benchmark.length) response = historicalResponse(cacheByKey);
    } else response = historicalResponse(cacheByKey);
    const niftyCache = cacheByKey.get(benchmarkKey);
    const now = response.evaluationNow || new Date(response.fetchedAt);
    $("#session-label").textContent = response.session ? "LAST TRADING SESSION · " + response.session : "CURRENT SESSION · " + istDate(now);
    const completed = response.results.filter((row) => row.candles && !row.error);
    const evaluated = [];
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
      evaluated.push(...applyDayLimits([...evaluation, ...s1], row.candles));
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
    fallbackPrices = new Map(response.results.filter((row) => row.instrumentKey && row.candles?.length)
      .map((row) => [row.instrumentKey, row.candles.at(-1)]));
    const keyBySymbol = new Map(completed.map((row) => [row.symbol, row.instrumentKey]));
    for (const item of evaluated) item.instrumentKey = keyBySymbol.get(item.symbol);
    renderResults(evaluated, response.fetchedAt, failedCount);
    await refreshPrices(lastRows);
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
  if (!$("#auto-scan").checked || !marketIsOpen()) return;
  const interval = historyLoadedAt && Date.now() - historyLoadedAt < 30 * 60 * 1000 ? 10 * 60 * 1000 : 5 * 60 * 1000;
  const delay = interval - (Date.now() % interval) + 1800;
  autoTimer = setTimeout(async () => {
    if ($("#auto-scan").checked) await scanNow();
    scheduleAutoScan();
  }, delay);
}

function stopAutoScan() {
  clearTimeout(autoTimer);
  autoTimer = null;
  $("#auto-scan").checked = false;
}

scanButton.addEventListener("click", scanNow);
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
