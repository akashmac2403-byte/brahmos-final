# Brahmos FINAL Upstox Scanner — Render Free

GitHub/Render repository for the supplied Brahmos FINAL 5-minute NSE F&O indicator. Original Pine Script: strategy/Brahmos_FINAL_Filtered.pine.

## Deploy on Render

1. Extract the ZIP. Create a GitHub repository and upload all extracted files directly into its root (including `server.js`, `render.yaml`, `api/`, `src/`, `lib/`). Do not upload the ZIP itself or a parent folder.
2. Sign in to [Render](https://dashboard.render.com/), choose **New → Web Service**, connect GitHub, and select that repository. A static site will not run the API.
3. Choose **Free** instance, **Node** runtime, build command `npm install`, start command `npm start`. Render may fill these from `render.yaml` when using **New → Blueprint** instead; both approaches work.
4. In the service **Environment** tab, add key **UPSTOX_ACCESS_TOKEN** and paste today's Upstox access token as its value. Save and deploy. Never commit this token to GitHub.
5. Wait for **Live** status and open the `onrender.com` URL. The first history download may take several minutes. Keep the browser tab open for automatic scans.

The **only required variable is UPSTOX_ACCESS_TOKEN**. The API Key and Secret are used to generate a token in Upstox; they are not needed by this scanner. Never add the token to GitHub or a client-side JavaScript file. To renew it, change the Render Environment variable. Upstox access tokens expire at 3:30 AM IST the following day.

Upstox official references: [token generation](https://upstox.com/developer/api-documentation/get-token/), [5-minute candles](https://upstox.com/developer/api-documentation/v3/get-intra-day-candle-data/), [historical candles](https://upstox.com/developer/api-documentation/v3/get-historical-candle-data/), [instrument master](https://upstox.com/developer/api-documentation/instruments/), [rate limits](https://upstox.com/developer/api-documentation/rate-limiting/).

## Scan behavior

- Active NSE F&O equity stocks come from Upstox's current instrument file. The count is shown in the app.
- Historical daily candles (from January 2000) and one month of 5-minute candles are cached in the browser. Each scan fetches today's 5-minute OHLCV bars. The first download can take several minutes and requires a browser with enough local storage.
- Brahmos BUY/SELL follows the opening setup, trend and volume confirmation, same-slot RVOL, score and time/gap/NIFTY/risk filters. S1 independently follows starred volume breakout, next-candle inside/HH/LL structure, trigger/stop, time/gap/NIFTY/relative-strength filters. The board shows strategy, levels and quantity for ₹1,000 risk.
- The Pine default shared daily limits are 3 entries or 2 stopped trades per stock. S1 confirming an active same-side Brahmos position is shown as confirmation without another entry. Brahmos books 50% at T1; S1 holds full quantity to T2 by default. The scanner does not track broker positions or place orders.
- Auto scan runs while the browser tab remains open. After a full history download it uses 10-minute scans for 30 minutes, then scans every 5 minutes to manage Upstox's 2,000 standard API requests per 30 minutes. Signals during warmup can appear up to 10 minutes late.
- The all-time S1 breakout uses Upstox daily candles from January 2000 onward; earlier exchange history may not be represented.
- This site is read-only and does not place trades. Anyone with the public URL can initiate market-data calls against your Upstox token. Render Free services sleep after 15 minutes of inactivity and can take roughly a minute to wake; scanning works only while the tab is open.

The JavaScript signal engine follows the Pine source, but live signal parity against TradingView and authenticated Upstox responses still needs to be checked with your account.
