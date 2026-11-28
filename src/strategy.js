const DEFAULTS = {
  buyOpeningBars: 6,
  sellOpeningBars: 6,
  maxBaseAge: 45,
  buyMinBody: 0.55,
  sellMinBody: 0.55,
  maxBuyWick: 0.25,
  maxSellWick: 0.25,
  enableOpeningBreakoutBuy: true,
  breakoutMinBody: 0.70,
  breakoutMaxWick: 0.15,
  breakoutMinGain: 1.0,
  ignoreStaleBase: true,
  enableGapSell: false,
  minOpenGap: 0.5,
  minGapDrop: 4.0,
  minGapBody: 0.40,
  maxGapWick: 0.40,
  confirmBars: 6,
  levelBufferPct: 0.10,
  confirmationMode: "Trend + volume",
  volumeMultiple: 1.1,
  atrLength: 14,
  maxChasePct: 5.0,
  requireVolumeFinal: true,
  volumeLookback: 20,
  sessLookback: 20,
  finalRvolMin: 1.5,
  minScore: 55,
  obvLookback: 5,
  useTime: true,
  startMin: 5,
  endMin: 45,
  useRvolCap: false,
  maxRvol: 4.0,
  useRisk: true,
  maxRiskPct: 0.8,
  useGap: true,
  maxGapPct: 1.5,
  useNifty: true,
  maxNiftyPct: 0.4,
  slAtrMult: 1.5,
  t1R: 1.0,
  t2R: 2.0
};

const finite = (value) => Number.isFinite(Number(value));
const num = (value) => finite(value) ? Number(value) : NaN;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : NaN;

function sma(values, end, length) {
  if (end - length + 1 < 0) return NaN;
  const slice = values.slice(end - length + 1, end + 1).filter(Number.isFinite);
  return slice.length === length ? mean(slice) : NaN;
}

function stdev(values, end, length) {
  const avg = sma(values, end, length);
  if (!Number.isFinite(avg)) return NaN;
  const slice = values.slice(end - length + 1, end + 1);
  return Math.sqrt(mean(slice.map((value) => (value - avg) ** 2)));
}

function highest(values, end, length) {
  if (end - length + 1 < 0) return NaN;
  const slice = values.slice(end - length + 1, end + 1);
  return slice.some((value) => !Number.isFinite(value)) ? NaN : Math.max(...slice);
}

function lowest(values, end, length) {
  if (end - length + 1 < 0) return NaN;
  const slice = values.slice(end - length + 1, end + 1);
  return slice.some((value) => !Number.isFinite(value)) ? NaN : Math.min(...slice);
}

function rma(values, length) {
  const output = Array(values.length).fill(NaN);
  let seed = [];
  let previous = NaN;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;
    if (!Number.isFinite(previous)) {
      seed.push(value);
      if (seed.length === length) {
        previous = mean(seed);
        output[i] = previous;
      }
    } else {
      previous = (previous * (length - 1) + value) / length;
      output[i] = previous;
    }
  }
  return output;
}

function ema(values, length) {
  const output = Array(values.length).fill(NaN);
  const alpha = 2 / (length + 1);
  let previous = NaN;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;
    previous = Number.isFinite(previous) ? alpha * value + (1 - alpha) * previous : value;
    output[i] = previous;
  }
  return output;
}

function trueRange(bars) {
  return bars.map((bar, index) => {
    if (!index) return bar.h - bar.l;
    const prior = bars[index - 1].c;
    return Math.max(bar.h - bar.l, Math.abs(bar.h - prior), Math.abs(bar.l - prior));
  });
}

function rsi(values, length) {
  const gains = Array(values.length).fill(NaN);
  const losses = Array(values.length).fill(NaN);
  for (let i = 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    gains[i] = Math.max(change, 0);
    losses[i] = Math.max(-change, 0);
  }
  const avgGain = rma(gains, length);
  const avgLoss = rma(losses, length);
  return values.map((_, i) => {
    if (!Number.isFinite(avgGain[i]) || !Number.isFinite(avgLoss[i])) return NaN;
    if (avgLoss[i] === 0) return 100;
    return 100 - 100 / (1 + avgGain[i] / avgLoss[i]);
  });
}

const dateCache = new Map();
const minuteCache = new Map();
function barDate(timestamp) {
  if (dateCache.has(timestamp)) return dateCache.get(timestamp);
  const value = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date(timestamp));
  dateCache.set(timestamp, value);
  return value;
}

function minutesFromOpen(timestamp) {
  if (minuteCache.has(timestamp)) return minuteCache.get(timestamp);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const value = Number(values.hour) * 60 + Number(values.minute) - 555;
  minuteCache.set(timestamp, value);
  return value;
}

function dailyContext(dailyBars, config, today) {
  const bars = dailyBars.filter((bar) =>
    bar.t && barDate(bar.t) < today && bar.o > 0 && bar.v >= 0
  ).slice(-160);
  if (bars.length < 65) return { ready: false, reason: "Need at least 65 completed daily candles." };
  const close = bars.map((bar) => bar.c);
  const high = bars.map((bar) => bar.h);
  const low = bars.map((bar) => bar.l);
  const volume = bars.map((bar) => bar.v);
  const basis = bars.map((_, i) => sma(close, i, 20));
  const dailyAtr = rma(trueRange(bars), 14);
  const dailyRsi = rsi(close, 14);
  const stochRaw = bars.map((_, i) => {
    const lo = lowest(low, i, 8);
    const hi = highest(high, i, 8);
    return Number.isFinite(lo) && hi > lo ? 100 * (close[i] - lo) / (hi - lo) : NaN;
  });
  const stochK = stochRaw.map((_, i) => sma(stochRaw, i, 5));
  const stochD = stochK.map((_, i) => sma(stochK, i, 3));
  const wvf = bars.map((_, i) => {
    const top = highest(close, i, 22);
    return Number.isFinite(top) && top > 0 ? 100 * (top - low[i]) / top : NaN;
  });
  const inverseWvf = bars.map((_, i) => {
    const bottom = lowest(close, i, 22);
    return Number.isFinite(bottom) && bottom > 0 ? 100 * (high[i] - bottom) / bottom : NaN;
  });
  const wvfUpper = wvf.map((_, i) => {
    const avg = sma(wvf, i, 20);
    const sd = stdev(wvf, i, 20);
    return Number.isFinite(avg) && Number.isFinite(sd) ? avg + 2 * sd : NaN;
  });
  const invUpper = inverseWvf.map((_, i) => {
    const avg = sma(inverseWvf, i, 20);
    const sd = stdev(inverseWvf, i, 20);
    return Number.isFinite(avg) && Number.isFinite(sd) ? avg + 2 * sd : NaN;
  });
  const baseHigh = Array(bars.length).fill(NaN);
  const baseLow = Array(bars.length).fill(NaN);
  const baseHighAge = Array(bars.length).fill(NaN);
  const baseLowAge = Array(bars.length).fill(NaN);
  let buyBaseBar = -1;
  let sellBaseBar = -1;
  let lastWhiteBar = -1000;
  let lastRedBar = -1000;
  let lastBuyBase = NaN;
  let lastSellBase = NaN;
  const buyNearSeries = Array(bars.length).fill(false);
  const buyCompressionSeries = Array(bars.length).fill(false);
  const buyReversalSeries = Array(bars.length).fill(false);
  const buyMomentumSeries = Array(bars.length).fill(false);
  const sellCeilingSeries = Array(bars.length).fill(false);
  const sellCompressionSeries = Array(bars.length).fill(false);
  const sellReversalSeries = Array(bars.length).fill(false);
  const sellMomentumSeries = Array(bars.length).fill(false);
  for (let i = 0; i < bars.length; i++) {
    const lowerBand = basis[i] - 2 * stdev(close, i, 20);
    const upperBand = basis[i] + 2 * stdev(close, i, 20);
    const lowerTouch = Number.isFinite(lowerBand) && low[i] <= lowerBand * 1.02;
    const upperTouch = Number.isFinite(upperBand) && high[i] >= upperBand * 0.98;
    let lowerAgo = -1;
    let upperAgo = -1;
    let greenAgo = -1;
    let extremeAgo = -1;
    for (let j = i; j >= Math.max(0, i - 28); j--) {
      if (lowerAgo < 0 && (j === i ? lowerTouch : Number.isFinite(basis[j]) && low[j] <= (basis[j] - 2 * stdev(close, j, 20)) * 1.02)) lowerAgo = i - j;
      if (upperAgo < 0 && (j === i ? upperTouch : Number.isFinite(basis[j]) && high[j] >= (basis[j] + 2 * stdev(close, j, 20)) * 0.98)) upperAgo = i - j;
      const green = Number.isFinite(wvfUpper[j]) && (wvf[j] >= wvfUpper[j] || wvf[j] >= highest(wvf, j, 50) * 0.85);
      const extreme = Number.isFinite(invUpper[j]) && (inverseWvf[j] >= invUpper[j] || inverseWvf[j] >= highest(inverseWvf, j, 50) * 0.85);
      if (greenAgo < 0 && green) greenAgo = i - j;
      if (extremeAgo < 0 && extreme) extremeAgo = i - j;
    }
    const greenWvf = Number.isFinite(wvfUpper[i]) && (wvf[i] >= wvfUpper[i] || wvf[i] >= highest(wvf, i, 50) * 0.85);
    const extreme = Number.isFinite(invUpper[i]) && (inverseWvf[i] >= invUpper[i] || inverseWvf[i] >= highest(inverseWvf, i, 50) * 0.85);
    const bottomContext = lowerAgo >= 1 && greenAgo >= 1 && lowerAgo <= 28 && greenAgo <= 28 && Math.abs(lowerAgo - greenAgo) <= 10;
    const topContext = upperAgo >= 1 && extremeAgo >= 1 && upperAgo <= 28 && extremeAgo <= 28 && Math.abs(upperAgo - extremeAgo) <= 10;
    const quietBuy = !greenWvf && wvf[i] <= highest(wvf, i, 28) * 0.5;
    const quietSell = !extreme && inverseWvf[i] <= highest(inverseWvf, i, 28) * 0.5;
    const range = Math.max(high[i] - low[i], 0.01);
    const compact = Number.isFinite(dailyAtr[i]) && Math.abs(close[i] - bars[i].o) / range <= 0.6 && range <= dailyAtr[i] * 1.15;
    const recoveryZone = Number.isFinite(basis[i]) && close[i] >= basis[i] && close[i] <= basis[i] + 2.25 * dailyAtr[i];
    const rejectionZone = Number.isFinite(basis[i]) && close[i] <= basis[i] && close[i] >= basis[i] - 2.25 * dailyAtr[i];
    const priorLow = i >= 12 ? Math.min(...low.slice(i - 12, i)) : NaN;
    const priorHigh = i >= 12 ? Math.max(...high.slice(i - 12, i)) : NaN;
    const priorRise = priorLow > 0 && i > 0 ? 100 * (close[i - 1] - priorLow) / priorLow : NaN;
    const priorFall = priorHigh > 0 && i > 0 ? 100 * (priorHigh - close[i - 1]) / priorHigh : NaN;
    const lowestClose5 = i >= 5 ? Math.min(...close.slice(i - 5, i)) : NaN;
    const highestClose5 = i >= 5 ? Math.max(...close.slice(i - 5, i)) : NaN;
    const recovered = Number.isFinite(priorRise) && (priorRise >= 3 || close[i] > basis[i]) && close[i] > lowestClose5;
    const rejected = Number.isFinite(priorFall) && (priorFall >= 3 || close[i] < basis[i]) && close[i] < highestClose5;
    const stochHealthy = Number.isFinite(stochK[i]) && Number.isFinite(stochD[i]) &&
      stochK[i] >= stochD[i] - 8 && stochK[i] >= stochK[i - 2] - 8;
    const stochWeak = Number.isFinite(stochK[i]) && Number.isFinite(stochD[i]) &&
      stochK[i] <= stochD[i] + 8 && stochK[i] <= stochK[i - 2] + 8;
    const buyCandidate = bottomContext && quietBuy && compact && recoveryZone && recovered && stochHealthy;
    const sellCandidate = topContext && quietSell && compact && rejectionZone && rejected && stochWeak;
    if (buyCandidate && i - lastWhiteBar > 6) {
      lastWhiteBar = i;
      buyBaseBar = i;
      lastBuyBase = high[i];
    }
    if (sellCandidate && i - lastRedBar > 6) {
      lastRedBar = i;
      sellBaseBar = i;
      lastSellBase = low[i];
    }
    baseHigh[i] = lastBuyBase;
    baseLow[i] = lastSellBase;
    baseHighAge[i] = buyBaseBar >= 0 ? i - buyBaseBar : NaN;
    baseLowAge[i] = sellBaseBar >= 0 ? i - sellBaseBar : NaN;
    buyNearSeries[i] = Number.isFinite(lastBuyBase) && close[i] >= lastBuyBase * 0.98 &&
      close[i] >= basis[i] - 0.5 * dailyAtr[i];
    buyCompressionSeries[i] = Number.isFinite(dailyAtr[i]) && i >= 2 &&
      Math.max(...high.slice(i - 2, i + 1)) - Math.min(...low.slice(i - 2, i + 1)) <= 2.5 * dailyAtr[i];
    buyReversalSeries[i] = i >= 2 && close[i] > close[i - 1] && close[i] > close[i - 2];
    buyMomentumSeries[i] = Number.isFinite(dailyRsi[i]) && dailyRsi[i] >= 45;
    sellCeilingSeries[i] = close[i] <= basis[i] + 0.5 * dailyAtr[i];
    sellCompressionSeries[i] = Number.isFinite(dailyAtr[i]) && i >= 2 &&
      Math.max(...high.slice(i - 2, i + 1)) - Math.min(...low.slice(i - 2, i + 1)) <= 2.5 * dailyAtr[i];
    sellReversalSeries[i] = i >= 2 && close[i] < close[i - 1] && close[i] < close[i - 2];
    sellMomentumSeries[i] = Number.isFinite(dailyRsi[i]) && dailyRsi[i] <= 55;
  }
  const last = bars.length - 1;
  const vol5 = sma(volume, last, 5);
  const vol20 = sma(volume, last, 20);
  const dailyVolRatio = vol20 > 0 ? vol5 / vol20 : NaN;
  let dailyObv = 0;
  const obv = volume.map((value, i) => {
    if (i > 0 && close[i] > close[i - 1]) dailyObv += value;
    else if (i > 0 && close[i] < close[i - 1]) dailyObv -= value;
    return dailyObv;
  });
  return {
    ready: true,
    bars,
    pdh: bars[last].h,
    pdl: bars[last].l,
    priorClose: bars[last].c,
    buyBase: baseHigh[last],
    buyAge: baseHighAge[last],
    buyNear: buyNearSeries[last],
    buyCompression: buyCompressionSeries[last],
    buyReversal: buyReversalSeries[last],
    buyMomentum: buyMomentumSeries[last],
    sellBase: baseLow[last],
    sellAge: baseLowAge[last],
    sellCeiling: sellCeilingSeries[last],
    sellCompression: sellCompressionSeries[last],
    sellReversal: sellReversalSeries[last],
    sellMomentum: sellMomentumSeries[last],
    dailyVolRatio,
    dailyObvUp: Number.isFinite(obv[last - 10]) && obv[last] > obv[last - 10],
    dailyObvDn: Number.isFinite(obv[last - 10]) && obv[last] < obv[last - 10]
  };
}

function uniqueBars(bars) {
  const byTime = new Map();
  for (const bar of bars || []) {
    if (!bar?.t || ![bar.o, bar.h, bar.l, bar.c, bar.v].every(finite)) continue;
    byTime.set(new Date(bar.t).getTime(), {
      t: bar.t, o: num(bar.o), h: num(bar.h), l: num(bar.l), c: num(bar.c), v: num(bar.v)
    });
  }
  return [...byTime.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

function isCompleted(bar, now) {
  return Date.parse(bar.t) + 5 * 60 * 1000 <= now.getTime();
}

function intradayIndicators(bars) {
  const close = bars.map((bar) => bar.c);
  const volume = bars.map((bar) => bar.v);
  const ema20 = ema(close, 20);
  const atr = rma(trueRange(bars), 14);
  const strength = rsi(close, 14);
  const obv = Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i++) {
    obv[i] = obv[i - 1] + (close[i] > close[i - 1] ? volume[i] : close[i] < close[i - 1] ? -volume[i] : 0);
  }
  const obvEma = ema(obv, 15);
  const vwap = Array(bars.length).fill(NaN);
  let session = "";
  let pv = 0;
  let vv = 0;
  for (let i = 0; i < bars.length; i++) {
    const day = barDate(bars[i].t);
    if (day !== session) {
      session = day;
      pv = 0;
      vv = 0;
    }
    pv += ((bars[i].h + bars[i].l + bars[i].c) / 3) * bars[i].v;
    vv += bars[i].v;
    vwap[i] = vv > 0 ? pv / vv : NaN;
  }
  return { ema20, atr, strength, obv, obvEma, vwap };
}

function makeRvolLookup(bars, day, config) {
  const slots = new Map();
  for (const bar of bars) {
    const barDay = barDate(bar.t);
    if (barDay >= day) continue;
    const offset = minutesFromOpen(bar.t);
    if (offset < 0 || offset >= 375) continue;
    const barSlot = Math.floor(offset / 5);
    if (!slots.has(barSlot)) slots.set(barSlot, new Map());
    const sessions = slots.get(barSlot);
    sessions.set(barDay, (sessions.get(barDay) || 0) + bar.v);
  }
  const slotAverages = new Map();
  for (const [slot, sessions] of slots) {
    const recent = [...sessions.keys()].sort().slice(-config.sessLookback)
      .map((session) => sessions.get(session)).filter((value) => value > 0);
    if (recent.length >= 5) slotAverages.set(slot, mean(recent));
  }
  return (index, minuteOffset) => {
    const average = slotAverages.get(Math.floor(minuteOffset / 5));
    const currentVolume = bars[index].v;
    if (average > 0) return { value: currentVolume / average, sameSlot: true };
    const recent = bars.slice(Math.max(0, index - config.volumeLookback), index).map((bar) => bar.v).filter((v) => v > 0);
    const fallback = mean(recent);
    return { value: fallback > 0 ? currentVolume / fallback : NaN, sameSlot: false };
  };
}

function percent(value, base) {
  return Number.isFinite(value) && Number.isFinite(base) && base > 0 ? (value / base - 1) * 100 : NaN;
}

function formatTime(timestamp) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(timestamp));
}

export function evaluateBrahmos({
  symbol,
  dailyBars,
  historicalFiveMinute,
  currentFiveMinute,
  benchmarkBars,
  now = new Date(),
  options = {}
}) {
  const config = { ...DEFAULTS, ...options };
  const today = barDate(now.toISOString());
  const daily = dailyContext(dailyBars, config, today);
  if (!daily.ready) return [{ symbol, status: "NO_DATA", detail: daily.reason }];
  const allBars = uniqueBars([...(historicalFiveMinute || []), ...(currentFiveMinute || [])]);
  const todayBars = allBars.filter((bar) => barDate(bar.t) === today && isCompleted(bar, now));
  if (!todayBars.length) return [{ symbol, status: "WAITING", detail: "No completed 5-minute candle yet for today." }];
  const indicators = intradayIndicators(allBars);
  const rvolForBar = makeRvolLookup(allBars, today, config);
  const bench = uniqueBars(benchmarkBars || []);
  const todayBenchmark = bench.filter((bar) => barDate(bar.t) === today && isCompleted(bar, now));
  const niftyOpen = todayBenchmark[0]?.o;
  const benchmarkAt = new Map(todayBenchmark.map((bar) => [Date.parse(bar.t), bar.c]));
  const closes = allBars.map((bar) => bar.c);
  const highs = allBars.map((bar) => bar.h);
  const lows = allBars.map((bar) => bar.l);
  const volumes = allBars.map((bar) => bar.v);
  const intradayRsi = indicators.strength;
  const output = [];
  let buyArmed = null;
  let sellArmed = null;
  let buyDone = false;
  let sellDone = false;
  const todaySet = new Set(todayBars.map((bar) => Date.parse(bar.t)));

  for (let i = 0; i < allBars.length; i++) {
    const bar = allBars[i];
    if (!todaySet.has(Date.parse(bar.t))) continue;
    const niftyChange = percent(benchmarkAt.get(Date.parse(bar.t)), niftyOpen);
    const niftyOK = !config.useNifty || (Number.isFinite(niftyChange) && Math.abs(niftyChange) <= config.maxNiftyPct);
    const offset = minutesFromOpen(bar.t);
    if (offset < 0 || offset >= 375) continue;
    const range = bar.h - bar.l;
    const buyBody = range > 0 ? (bar.c - bar.o) / range : NaN;
    const sellBody = range > 0 ? (bar.o - bar.c) / range : NaN;
    const upperWick = range > 0 ? (bar.h - bar.c) / range : NaN;
    const lowerWick = range > 0 ? (bar.c - bar.l) / range : NaN;
    const buyCandle = bar.c > bar.o && buyBody >= config.buyMinBody && upperWick <= config.maxBuyWick;
    const sellCandle = bar.c < bar.o && sellBody >= config.sellMinBody && lowerWick <= config.maxSellWick;
    const buyDailyReady = Number.isFinite(daily.buyAge) && daily.buyAge <= config.maxBaseAge &&
      daily.buyNear && daily.buyMomentum && (daily.buyCompression || daily.buyReversal);
    const sellDailyReady = Number.isFinite(daily.sellAge) && daily.sellAge <= config.maxBaseAge &&
      daily.sellCeiling && daily.sellMomentum && (daily.sellCompression || daily.sellReversal);
    const buyLevel = daily.pdh * (1 + config.levelBufferPct / 100);
    const sellLevel = daily.pdl * (1 - config.levelBufferPct / 100);
    const baseStale = config.ignoreStaleBase && (!Number.isFinite(daily.buyAge) || daily.buyAge > config.maxBaseAge);
    const notChased = bar.c <= daily.pdh * (1 + config.maxChasePct / 100);
    const buyWindow = offset >= 0 && offset < config.buyOpeningBars * 5;
    const sellWindow = offset >= 0 && offset < config.sellOpeningBars * 5;
    const buyBaseSetup = buyWindow && buyDailyReady && buyCandle &&
      bar.h > daily.pdh && bar.c > buyLevel && bar.c > daily.buyBase && notChased;
    const buyBreakoutSetup = buyWindow && config.enableOpeningBreakoutBuy && bar.o <= daily.pdh &&
      bar.c > buyLevel && bar.c > bar.o && buyBody >= config.breakoutMinBody &&
      upperWick <= config.breakoutMaxWick && bar.c >= daily.priorClose * (1 + config.breakoutMinGain / 100) &&
      (!Number.isFinite(daily.buyBase) || baseStale || bar.c > daily.buyBase) && notChased;
    const buySetup = buyBaseSetup || buyBreakoutSetup;
    const sellNear = Number.isFinite(daily.sellBase) && daily.priorClose <= daily.sellBase * 1.02;
    const sellRejection = Number.isFinite(daily.sellBase) && bar.o >= daily.sellBase &&
      bar.c < daily.sellBase && bar.c < daily.pdl;
    const crossedPdlDown = bar.o >= daily.pdl && bar.c < sellLevel;
    const sellBaseSetup = sellWindow && sellDailyReady && (sellNear || sellRejection) &&
      sellCandle && crossedPdlDown && bar.c <= daily.priorClose * 0.99 && bar.c < daily.sellBase;
    const sellGapSetup = config.enableGapSell && sellWindow && bar.o <= daily.pdl * (1 - config.minOpenGap / 100) &&
      bar.c < sellLevel && bar.c < bar.o && sellBody >= config.minGapBody && lowerWick <= config.maxGapWick &&
      bar.c <= daily.priorClose * (1 - config.minGapDrop / 100);
    const sellSetup = sellBaseSetup || sellGapSetup;

    const buyIndex = buyArmed ? allBars.findIndex((item) => Date.parse(item.t) === buyArmed.time) : -1;
    const sellIndex = sellArmed ? allBars.findIndex((item) => Date.parse(item.t) === sellArmed.time) : -1;
    if (buyArmed && (bar.c <= buyLevel || i - buyIndex > config.confirmBars)) buyArmed = null;
    if (sellArmed && (bar.c >= sellLevel || i - sellIndex > config.confirmBars)) sellArmed = null;
    if (buySetup && !buyDone && !buyArmed) {
      buyArmed = { time: Date.parse(bar.t), high: bar.h, low: bar.l, breakout: buyBreakoutSetup && !buyBaseSetup };
    }
    if (sellSetup && !sellDone && !sellArmed) {
      sellArmed = { time: Date.parse(bar.t), low: bar.l, high: bar.h, gap: sellGapSetup && !sellBaseSetup };
    }
    const armedBuyIndex = buyArmed ? allBars.findIndex((item) => Date.parse(item.t) === buyArmed.time) : -1;
    const armedSellIndex = sellArmed ? allBars.findIndex((item) => Date.parse(item.t) === sellArmed.time) : -1;
    const buyBars = buyArmed ? i - armedBuyIndex : NaN;
    const sellBars = sellArmed ? i - armedSellIndex : NaN;
    const buyWaiting = Number.isFinite(buyBars) && buyBars >= 1 && buyBars <= config.confirmBars && !buyDone;
    const sellWaiting = Number.isFinite(sellBars) && sellBars >= 1 && sellBars <= config.confirmBars && !sellDone;
    const previousHigh3 = i >= 3 ? Math.max(...highs.slice(i - 3, i)) : NaN;
    const previousLow3 = i >= 3 ? Math.min(...lows.slice(i - 3, i)) : NaN;
    const previousVol20 = i >= 20 ? mean(volumes.slice(i - 20, i)) : NaN;
    const volumeReady = previousVol20 > 0 && bar.v >= previousVol20 * config.volumeMultiple;
    const strongGreen = bar.c > bar.o && buyBody >= 0.40;
    const strongRed = bar.c < bar.o && sellBody >= 0.40;
    const vwap = indicators.vwap[i];
    const ema20 = indicators.ema20[i];
    const trendBuy = strongGreen && bar.c > previousHigh3 && bar.c > ema20 && bar.c > vwap;
    const trendSell = strongRed && bar.c < previousLow3 && bar.c < ema20 && bar.c < vwap;
    const rsiCrossUp = i > 0 && intradayRsi[i] > 55 && intradayRsi[i - 1] <= 55;
    const rsiCrossDn = i > 0 && intradayRsi[i] < 45 && intradayRsi[i - 1] >= 45;
    const momentumBuy = strongGreen && rsiCrossUp && bar.c > ema20 && bar.c > vwap;
    const momentumSell = strongRed && rsiCrossDn && bar.c < ema20 && bar.c < vwap;
    const volumeBuy = trendBuy && volumeReady;
    const volumeSell = trendSell && volumeReady;
    const confirmBuy = config.confirmationMode === "Trend break" ? trendBuy :
      config.confirmationMode === "Momentum" ? momentumBuy :
      config.confirmationMode === "Volume break" ? volumeBuy :
      config.confirmationMode === "Trend + volume" ? trendBuy && volumeReady :
      trendBuy || momentumBuy || volumeBuy;
    const confirmSell = config.confirmationMode === "Trend break" ? trendSell :
      config.confirmationMode === "Momentum" ? momentumSell :
      config.confirmationMode === "Volume break" ? volumeSell :
      config.confirmationMode === "Trend + volume" ? trendSell && volumeReady :
      trendSell || momentumSell || volumeSell;
    const rvolInfo = rvolForBar(i, offset);
    const rvol = rvolInfo.value;
    const rvolPts = Number.isFinite(rvol) ? Math.min(rvol / 3, 1) * 30 : 0;
    const obvBull = i >= config.obvLookback && indicators.obv[i] > indicators.obv[i - config.obvLookback] &&
      indicators.obv[i] > indicators.obvEma[i];
    const obvBear = i >= config.obvLookback && indicators.obv[i] < indicators.obv[i - config.obvLookback] &&
      indicators.obv[i] < indicators.obvEma[i];
    const dailyDry = Number.isFinite(daily.dailyVolRatio) && daily.dailyVolRatio <= 0.85;
    const buyScore = rvolPts + (obvBull ? 15 : 0) + Math.min(Math.max(buyBody, 0), 1) * 10 +
      (1 - Math.min(upperWick, 0.5) * 2) * 10 + (dailyDry ? 10 : 0) +
      (daily.dailyObvUp ? 5 : 0) + (bar.c > vwap && bar.c > ema20 ? 10 : 0) +
      (Number.isFinite(daily.buyAge) ? Math.max(0, 1 - daily.buyAge / config.maxBaseAge) * 10 : 0);
    const sellScore = rvolPts + (obvBear ? 15 : 0) + Math.min(Math.max(sellBody, 0), 1) * 10 +
      (1 - Math.min(lowerWick, 0.5) * 2) * 10 + (bar.c < vwap && bar.c < ema20 ? 15 : 0) +
      (daily.dailyObvDn ? 10 : 0) +
      (Number.isFinite(daily.sellAge) ? Math.max(0, 1 - daily.sellAge / config.maxBaseAge) * 10 : 0);
    const buyVolumeOK = !config.requireVolumeFinal || (rvol >= config.finalRvolMin && buyScore >= config.minScore);
    const sellVolumeOK = !config.requireVolumeFinal || (rvol >= config.finalRvolMin && sellScore >= config.minScore);
    const coreBuy = buyWaiting && confirmBuy && bar.c > buyArmed.high && bar.c > buyLevel &&
      (buyArmed.breakout ? (!Number.isFinite(daily.buyBase) || baseStale || bar.c > daily.buyBase) : bar.c > daily.buyBase) &&
      buyVolumeOK && offset < 360 && Number.isFinite(indicators.atr[i]);
    const coreSell = sellWaiting && confirmSell && bar.c < sellLevel && bar.c < sellArmed.low &&
      (sellArmed.gap || bar.c < daily.sellBase) && sellVolumeOK && offset < 360 &&
      Number.isFinite(indicators.atr[i]);
    if (!coreBuy && !coreSell) continue;
    const isBuy = coreBuy;
    if (isBuy) buyDone = true;
    else sellDone = true;
    const armed = isBuy ? buyArmed : sellArmed;
    const sl = isBuy ? Math.max(armed.low, bar.c - config.slAtrMult * indicators.atr[i]) :
      Math.min(armed.high, bar.c + config.slAtrMult * indicators.atr[i]);
    const riskPct = isBuy ? 100 * (bar.c - sl) / bar.c : 100 * (sl - bar.c) / bar.c;
    const gapPct = percent(todayBars[0]?.o, daily.priorClose);
    const timeOK = !config.useTime || (offset >= config.startMin && offset < config.endMin);
    const riskOK = riskPct > 0 && (!config.useRisk || riskPct <= config.maxRiskPct);
    const gapOK = !config.useGap || (Number.isFinite(gapPct) && (isBuy ? gapPct < config.maxGapPct : gapPct > -config.maxGapPct));
    const rvolCapOK = !config.useRvolCap || (Number.isFinite(rvol) && rvol < config.maxRvol);
    const allowed = timeOK && riskOK && gapOK && niftyOK && rvolCapOK;
    const reasons = [];
    if (!timeOK) reasons.push("Outside signal time window");
    if (!riskOK) reasons.push("Entry-to-stop risk " + riskPct.toFixed(2) + "% exceeds limit");
    if (!gapOK) reasons.push("Opening gap filter failed (" + (Number.isFinite(gapPct) ? gapPct.toFixed(2) : "n/a") + "%)");
    if (!niftyOK) reasons.push("NIFTY move " + (Number.isFinite(niftyChange) ? niftyChange.toFixed(2) : "n/a") + "% exceeds limit");
    if (!rvolCapOK) reasons.push("RVOL spike exceeds cap");
    const r = Math.abs(bar.c - sl);
    output.push({
      symbol,
      strategy: "BRAHMOS",
      side: isBuy ? "BUY" : "SELL",
      status: allowed ? "SIGNAL" : "BLOCKED",
      setup: isBuy ? (armed.breakout ? "PDH BREAKOUT" : "BASE") : (armed.gap ? "GAP" : "BASE"),
      time: formatTime(bar.t),
      candleTime: bar.t,
      entry: bar.c,
      stop: sl,
      t1: bar.c + (isBuy ? 1 : -1) * r * config.t1R,
      t2: bar.c + (isBuy ? 1 : -1) * r * config.t2R,
      riskPct,
      rvol,
      rvolType: rvolInfo.sameSlot ? "same-time slot" : "recent bars fallback",
      score: isBuy ? buyScore : sellScore,
      gapPct,
      niftyChange,
      exitPlan: "50% at T1, remaining at T2",
      reasons
    });
  }
  if (output.length) return output;
  if (buyArmed || sellArmed) return [{
    symbol, status: buyArmed ? "ARMED BUY" : "ARMED SELL",
    detail: "Opening setup is armed; waiting for the confirmation candle."
  }];
  return [{ symbol, status: "NO SIGNAL", detail: "No Brahmos FINAL entry confirmed in the current session." }];
}

export { DEFAULTS };
