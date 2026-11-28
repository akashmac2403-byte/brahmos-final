# Brahmos FINAL Upstox Scanner — Render Free

GitHub/Render repository for the supplied Brahmos FINAL 5-minute NSE F&O indicator. Original Pine Script: strategy/Brahmos_FINAL_Filtered.pine.

## Deploy on Render

1. Extract the ZIP. Create a GitHub repository and upload all extracted files directly into its root (including `server.js`, `render.yaml`, `api/`, `src/`, `lib/`). Do not upload the ZIP itself or a parent folder.
2. Sign in to [Render](https://dashboard.render.com/), choose **New → Web Service**, connect GitHub, and select that repository. A static site will not run the API.
3. Choose **Free** instance, **Node** runtime, build command `npm install`, start command `npm start`. Render may fill these from `render.yaml` when using **New → Blueprint** instead; both approaches work.
4. In Upstox **My Apps → Brahmos FINAL**, edit the app's **Redirect URL** to `https://brahmos-final.onrender.com/auth/callback` (replace the host if your actual Render URL differs), then save. The old Vercel callback URL must be replaced. Leave Postback and Notifier blank for this flow.
5. In your Render service → **Environment → Add Environment Variable**, set exactly these three keys, using the matching app credentials:

   | Key | Value |
   | --- | --- |
   | `UPSTOX_API_KEY` | API Key shown under Brahmos FINAL in Upstox |
   | `UPSTOX_API_SECRET` | API Secret from the same Upstox app |
   | `UPSTOX_REDIRECT_URL` | Exact same `https://brahmos-final.onrender.com/auth/callback` URL registered in Upstox |

   Remove the old `UPSTOX_ACCESS_TOKEN` variable. Never commit credentials to GitHub.
6. Save and deploy. Open the `onrender.com` URL and click **Connect Upstox**. Complete login on Upstox; the scanner receives a token through the callback and keeps it in an encrypted, HTTP-only browser cookie. Repeat login after token expiry. The first history download is paced and can take several minutes for all 218 stocks. On holidays and after market hours, **Scan now** evaluates the most recent completed trading session from historical candles without asking for today's intraday candles. Keep the browser tab open for automatic market-hour scans. If the account already exhausted its rolling quota, wait for the quota window and press **Refresh F&O list** to resume cached progress.

The **three required variables are UPSTOX_API_KEY, UPSTOX_API_SECRET, and UPSTOX_REDIRECT_URL**. Access tokens are generated after browser login and expire at 3:30 AM IST the following day. A new app token on the same Upstox account does not reset user-level API request limits.

Upstox official references: [token generation](https://upstox.com/developer/api-documentation/get-token/), [5-minute candles](https://upstox.com/developer/api-documentation/v3/get-intra-day-candle-data/), [historical candles](https://upstox.com/developer/api-documentation/v3/get-historical-candle-data/), [instrument master](https://upstox.com/developer/api-documentation/instruments/), [rate limits](https://upstox.com/developer/api-documentation/rate-limiting/).

## What's new in v1.7 — morning watchlist scanner

- New **Watchlist scanner** table above the signal board. It runs your Chartink rules on every closed 5-minute candle (no extra Upstox calls — same scan data):
  1. Close > daily EMA 20 (today's close = current price)
  2. Volume > 2 × average of the last 20 five-minute candles
  3. Close > highest daily high of the last 5 days, as of the previous candle (today's running high included)
  4. Close ≥ candle High × 0.95
  5. Close > Open
  6. Close > previous 5-minute close
- Each row shows the stock's **sector**, the sector's **gainer rank** at the first scan candle and now (#1 = top gaining sector, out of 17), first scan time, every candle that passed, % change, volume multiple, LTP, and any **Brahmos / S1 BUY signal** on that stock. Rows with a Pine BUY signal are green.
- **Candles till** selector (09:20 … full day, default 09:45). Times follow Chartink: "09:20" = the 09:20 candle, ready at about 9:25.
- Backtest Oct 20–Nov 27 (cash data): 09:20 candle ≈ 6 stocks/day, 25% of them finish in the day's top 10; Pine BUY signals on watchlist stocks averaged +0.33R vs +0.15R elsewhere.
- Data is NSE cash (Upstox NSE_EQ), not futures, so a few volume-based hits can differ from Chartink's futures scan.

## What's new in v1.6.2

- 🏭 1★ (half-size) rows no longer use up the 10-trade day limit. Backtest Oct–Nov: +78.3R → +90.8R, same 4.9R max drawdown, because 1★ rows were blocking better trades later in the day.

## What's new in v1.6.1

- SETUP shows 📦 NR7 / NR4 / INSIDE when the previous daily candle was compressed. Info only.
- Tested as its own setup (daily NR4/NR7/inside or tight 5-day range + 5-minute PDH/PDL or 5/10-day swing breakout with same-time RVOL >= 2): about +0.04 to +0.14R a trade, often negative in October, so it is not a TAKE rule.
- As a tag on v1.6 TAKE trades it helped in both months: Oct +0.56R vs +0.21R, Nov +0.41R vs +0.29R per trade.

## What's new in v1.6 — sector filter, 1★ + sector, 10 trades a day

Backtest Oct–Nov 2026 (Yahoo 5-minute data, 227 F&O stocks, 38 sessions, 0.06% cost):

| Plan | Trades | T1 | Net R | Max DD |
|---|---|---|---|---|
| v1.5 (cap 4) | 98 | 64% | +46.4 | 1.8R |
| v1.5 rules, cap 10 | 131 | 63% | +58.6 | 1.9R |
| + skip when sector moves against | 119 | 65% | +62.1 | 3.2R |
| + 🏭 SECTOR TOP-3 (plain Brahmos / amber) | 158 | 65% | +75.6 | 3.2R |
| + 🏭 1★ S1 + sector top-3 (full size) | 234 | 59% | +91.1 | 6.7R |

1★ rows are taken at half quantity because they add about +0.20R a trade with a much deeper drawdown.

- New SECTOR column: sector index, rank among 17 NSE sectors, move vs previous close in the trade direction.
- Sector index keys are resolved from the Upstox instrument file (`/api/universe` returns `sectors`); their candles come with the first intraday batch.
- Max 10 new trades a day, one per stock.

## What's new in v1.5 — trade plan from the full backtest

Backtest: scanner engine on Yahoo 5-minute data, 212 F&O stocks, 39 sessions (30 Sep – 27 Nov 2026), about 0.06% round-trip cost and slippage included.

| Board rule | Trades | T1 hit | Net R / trade |
|---|---|---|---|
| Old: every Brahmos signal | 153 | 63% | +0.20 |
| ⚡ EARLY (Brahmos row) | 44 | 68% | +0.27 |
| ★ A+ (S1 row of the pair) | 40 | 67% | +0.69 |
| 🚀 S1 OPEN (09:25 S1 signal) | 99 | 57% | +0.46 |
| ⚠ S1 FILTERED (amber) | 48 | 56% | +0.04 → removed |
| S1 signals after 09:25 | 138 | 42% | ≈ 0 → removed |
| **v1.5 plan combined, one trade per stock** | **130 (3.3/day)** | **62%** | **+0.43, max drawdown 1.8R** |

- Only TAKE rows count in NET R and alerts. Max 4 new trades a day, one per stock.
- Amber rows moved to the lower panel as watch only.
- Auto scan can be switched on before the open; it waits and scans at 09:20:02.

## What's new in v1.4

- **⚡ EARLY · S1 MASTER READY** — a Brahmos SIGNAL is tagged the moment it closes if a same-side S1 master candle (2+ stars, passing the S1 gap/time/NIFTY-or-RS filters) has already closed that session. In the 50-session backtest, 31 of the 40 Brahmos + S1 pairs already had their S1 master by the Brahmos candle, so this shows most pairs 5-15 minutes earlier. Not separately backtested.
- **⏳ S1 ARMED · ABOVE/BELOW trigger** — when a stock already has a same-side Brahmos SIGNAL and S1 has its master + inside/HH/LL candle but has not triggered yet, the row shows the trigger, stop, T1/T2 and quantity so a stop order can be placed in advance. A stop order fills earlier than the 5-minute close used in the backtest.
- **Alerts + sound** toggle: browser notification and a short beep once per new A+, EARLY or ARMED row each day (allow notifications when asked).
- Open and connect the scanner by about 08:40 so the history download finishes before 09:15; otherwise the first 30 minutes after the download scan every 10 minutes instead of 5.

## What's new in v1.3

- The signal board now shows **only Brahmos + S1 agreement rows** by default: green **★ A+ BRAHMOS + S1** and amber **⚠ S1 FILTERED** (both rows of each pair). The Blocked panel and the BUY/SELL/NET R cards follow the same view. Turn on **Show all signals** above the board to see every entry again.
- An agreement row appears only once the S1 setup has fired, usually 0-15 minutes after the Brahmos signal.

## What's new in v1.2

- **CURRENT** column: latest 5-minute close from the most recent scan (updates every auto scan).
- **% FROM ENTRY**: direction-adjusted move from entry to current price. Green = profit, red = loss.
- **RESULT (R)**: booked R for closed trades (marked ✓, per plan: SL -1R, T1+BE +0.5R, Brahmos T2 +1.5R, S1 T2 +2R); for open trades, current price vs entry.
- **LIVE** column tracks each entry from the candles after the signal: OPEN, T1 HIT · 50% BOOKED, T1 + BE EXIT, T2 HIT, SL HIT (Brahmos books 50% at T1 and moves the stop to entry; S1 holds full quantity to T2).
- **NET R** card: closed trades at their exit R + open trades at current price (SIGNAL rows only).
- **Blocked signals** now appear in their own panel with the block reason visible and an "IF TAKEN" outcome for review.
- Agreement tags from the 50-session backtest of this same engine: **★ A+ BRAHMOS + S1** (77.5% T1 hit, 65% T2 hit, 40 trades) and **⚠ S1 FILTERED** (51% T1 hit, 55 trades). Small samples; guidance only.

## Scan behavior

- Active NSE F&O equity stocks come from Upstox's current instrument file. The count is shown in the app.
- Historical daily candles (from January 2000) and one month of 5-minute candles are cached in the browser. Each scan fetches today's 5-minute OHLCV bars. A shared server queue spaces Upstox requests and retries short 429 bursts. The first download requires a browser with enough local storage; completed batches remain cached if loading is interrupted.
- Signal evaluation runs in small browser batches so the page remains responsive while processing all F&O stocks. The same-time-slot volume baseline is prepared once per stock instead of recalculated for every candle.
- Brahmos BUY/SELL follows the opening setup, trend and volume confirmation, same-slot RVOL, score and time/gap/NIFTY/risk filters. S1 independently follows starred volume breakout, next-candle inside/HH/LL structure, trigger/stop, time/gap/NIFTY/relative-strength filters. The board shows strategy, levels and quantity for ₹1,000 risk.
- The Agreement column highlights same-stock, same-direction, same-session Brahmos + S1 entries in green only when both pass. If Brahmos passes but the S1 setup is blocked, both rows are amber and labelled **S1 FILTERED**; this is not a confirmed confluence or a second trade. Opposite-direction signals are never paired.
- The Pine default shared daily limits are 3 entries or 2 stopped trades per stock. S1 confirming an active same-side Brahmos position is shown as confirmation without another entry. Brahmos books 50% at T1; S1 holds full quantity to T2 by default. The scanner does not track broker positions or place orders.
- Auto scan runs while the browser tab remains open. After a full history download it uses 10-minute scans for 30 minutes, then scans every 5 minutes to manage Upstox's 2,000 standard API requests per 30 minutes. Signals during warmup can appear up to 10 minutes late.
- The all-time S1 breakout uses Upstox daily candles from January 2000 onward; earlier exchange history may not be represented.
- This site is read-only and does not place trades. Anyone with the public URL can initiate market-data calls against your Upstox token. Render Free services sleep after 15 minutes of inactivity and can take roughly a minute to wake; scanning works only while the tab is open.

The JavaScript signal engine follows the Pine source, but live signal parity against TradingView and authenticated Upstox responses still needs to be checked with your account.
