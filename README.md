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

## Scan behavior

- Active NSE F&O equity stocks come from Upstox's current instrument file. The count is shown in the app.
- Historical daily candles (from January 2000) and one month of 5-minute candles are cached in the browser. Each scan fetches today's 5-minute OHLCV bars. A shared server queue spaces Upstox requests and retries short 429 bursts. The first download requires a browser with enough local storage; completed batches remain cached if loading is interrupted.
- Signal evaluation runs in small browser batches so the page remains responsive while processing all F&O stocks. The same-time-slot volume baseline is prepared once per stock instead of recalculated for every candle.
- Brahmos BUY/SELL follows the opening setup, trend and volume confirmation, same-slot RVOL, score and time/gap/NIFTY/risk filters. S1 independently follows starred volume breakout, next-candle inside/HH/LL structure, trigger/stop, time/gap/NIFTY/relative-strength filters. The board shows strategy, levels and quantity for ₹1,000 risk.
- The Agreement column highlights same-stock, same-direction, same-session Brahmos + S1 entries in green only when both pass. If Brahmos passes but the S1 setup is blocked, both rows are amber and labelled **S1 FILTERED**; this is not a confirmed confluence or a second trade. Opposite-direction signals are never paired.
- The signal board shows only candidates stamped before 10:00 AM IST (09:59 and earlier). Strategy day limits are still evaluated against the full session. CURRENT PRICE requests one Upstox full-quote snapshot for the visible NSE equity keys. Quote timestamp is displayed under the table; on holidays it can reflect the previous trading session. MOVE % is `(current - entry) / entry × 100` for BUY and `(entry - current) / entry × 100` for SELL. This is price movement from the signal level, not realized P&L. BLOCKED rows show hypothetical movement only.
- When the Upstox token expires, the app offers **Reconnect Upstox**. It still displays the cached last-session 5-minute candle close with a `†` marker and calculates movement from that close. The note below the board explicitly says this is not the current quote. Reconnect to retrieve current Upstox quotes; historical signal entries remain available from cache.
- The Pine default shared daily limits are 3 entries or 2 stopped trades per stock. S1 confirming an active same-side Brahmos position is shown as confirmation without another entry. Brahmos books 50% at T1; S1 holds full quantity to T2 by default. The scanner does not track broker positions or place orders.
- Auto scan runs while the browser tab remains open. After a full history download it uses 10-minute scans for 30 minutes, then scans every 5 minutes to manage Upstox's 2,000 standard API requests per 30 minutes. Signals during warmup can appear up to 10 minutes late.
- The all-time S1 breakout uses Upstox daily candles from January 2000 onward; earlier exchange history may not be represented.
- This site is read-only and does not place trades. Anyone with the public URL can initiate market-data calls against your Upstox token. Render Free services sleep after 15 minutes of inactivity and can take roughly a minute to wake; scanning works only while the tab is open.

The JavaScript signal engine follows the Pine source, but live signal parity against TradingView and authenticated Upstox responses still needs to be checked with your account.
