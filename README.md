# Chart Agent — Real-Market Signals

A single-page chart monitor covering the real markets Deriv quotes. It displays M5 and M1 candles, computes the M5 slope and the latest three-closed-candle net displacement for both timeframes, and asks an AI model whether the setup is viable.

## Current scope

- The market picker lists every **real** market the Deriv feed returns, grouped by asset class:
  - **Forex** — 25 majors and minors (`frxEURUSD` …)
  - **Metals** — Gold, Silver, Platinum, Palladium (`frxXAUUSD`, `frxXAGUSD`, `frxXPTUSD`, `frxXPDUSD`)
  - **Crypto** — BTC/USD, ETH/USD (`cryBTCUSD`, `cryETHUSD`)
  - **Indices** — 12 cash indices (`OTC_SPC` US 500, `OTC_NDX` US Tech 100, `OTC_FTSE` UK 100, …)
- Deriv's synthetic / derived indices (Volatility, Boom/Crash, Step, Jump, Range, Bull/Bear) and the basket
  symbols are deliberately **not** listed. The feed tags them `market: "synthetic_index"`; the browser filter
  (`assetClassOf` / `ASSET_CLASSES` in `index.single.html`) and the relay filter (`isRealMarket` in
  `api/deriv.mjs`) both drop them. Add an entry to `ASSET_CLASSES` and to `REAL_MARKETS` to bring one back.
- Each asset class carries its own market profile in the prompt: forex talks pips and sessions, metals talk
  dollars and ounce precision, crypto notes 24/7 trading and thinner weekend liquidity, indices note cash
  sessions and point distances. Quote precision comes from the broker's `pip_size`, so Gold prints 2 decimals,
  Silver 4, BTC/USD 3, EUR/USD 5 and USD/JPY 3.
- Scalping is the active strategy for every instrument. The M5 slope (20-bar regression, ±1.0 ATR) sets direction and always wins.
- The momentum gate reads the last **five** closed candles on **both** timeframes (M5 and M1), the same window on each. The net close-to-close move is divided by that timeframe's ATR(14): **+0.25 ATR or more is up**, **−0.25 ATR or less is down**, anything between is **flat / inside the noise band**.
- The M5 reading is the gate and must align with the slope. The M1 reading is timing: aligned is a clean setup, flat is neutral and allowed, against blocks. A flat reading is never treated as "against the slope".
- The context also reports how many close-to-close steps inside the five bars went with the slope (e.g. `3 up / 1 down of 4 closes`) as strength of evidence, not as a separate gate.
- This replaced the old three-bar check, which compared two closes and flipped to "against the slope" on a single pullback candle inside an intact trend.
- The model weighs visible price action, nearby support/resistance, recent swing structure, and the app's knife-guard warning. The required momentum checks must pass; supporting confluence is not an all-items checklist.
- The model returns `LONG`, `SHORT`, or `NO TRADE` with a short reason. `LONG` and `SHORT` include an entry-price bracket chosen from the live quote, guided by nearby chart structure when useful; `NO TRADE` has no bracket. Stops, targets, reward-to-risk, position size, and other risk-management levels remain outside the model.
- **Closed markets cannot be analysed.** Deriv reports `exchange_is_open` per symbol and the app re-reads it every 30 seconds (and on tab focus). While the broker says a market is shut or suspended, a closed banner appears, **Check now** is disabled, the readiness panel shows `BLOCKED`, and the model is never called. Markets that trade 24/7 (crypto) stay analysable because the feed reports them open. The chart and live prices remain available for a closed market — only the AI call is withheld — and the block lifts by itself when the market reopens. No session schedules are hardcoded, so DST, holidays and broker changes need no maintenance.
- **There are no automatic checks.** Nothing is sent to the model until the trader presses **Check now**.
- A live readiness panel under the chart recomputes the slope, the five-bar displacement on both timeframes and the gate verdict on every tick. It calls no model and costs no quota, so an alignment can be spotted before a check is spent.
- Intraday and Position remain in the code for later work, but their UI buttons are disabled.

## Layout

Everything sits at the repository root except the two Vercel functions in `api/`.

| Path | What it is |
|---|---|
| `index.single.html` | Authoritative frontend source (markup, styles and script). Edit this. |
| `index.html`, `app.css`, `app0.js` … | Generated browser assets. |
| `build_assets.py` | Splits the source into small, syntax-checked browser assets and writes `MANIFEST.sha1`. |
| `api/analyze.mjs` | Serverless AI relay. Reads `GEMINI_API_KEY` and `OPENROUTER_API_KEY` from the environment. |
| `api/deriv.mjs` | Serverless live-data relay; passes only real markets (forex, metals, crypto, indices) and keeps `pip_size` for quote precision. |
| `vercel.json` | Static deployment settings. |

## Editing

1. Edit `index.single.html`.
2. Regenerate the deployable files:

   ```sh
   python3 build_assets.py
   ```

3. Commit the source and generated files together. The script checks each JavaScript piece with `node --check` and refuses to write pieces that do not parse.

## Deploying

The repository deploys directly from its root with no build step. Set `GEMINI_API_KEY` and/or `OPENROUTER_API_KEY` in the Vercel Production environment. The existing `chart-agent` project may need Git deployments enabled under Settings → Git, or can be deployed with the Vercel CLI.

The functions need Node 22 or newer. The AI function skips its extra daily context for Scalping so those checks stay focused on M5/M1.
