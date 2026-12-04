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
- **The app supplies evidence; the model decides.** There is no app-computed trend, slope, momentum or range verdict any more. On every check the model receives:
  - a composited chart image (M5 + M1 panels) for shape, wicks and rhythm, and
  - the raw OHLC of every timeframe as closed bars — M5 (40), M1 (40), H1 (24) — with per-timeframe range, ATR(14) and the most recent turning points.
- ATR is supplied **for scale only**. The prompt states explicitly that it must not be read as a direction.
- The model works top-down (H1 context, M5 structure, M1 timing), must cite at least two specific prices from the OHLC tables in `trend_read` and `momentum`, and returns `NO TRADE` if it cannot. Most honest answers are `NO TRADE`.
- The response carries its own structure read: `trend_read` (HTF structure with cited highs/lows, the price where that structure breaks, a one-line summary), `structure_notes`, `momentum`, plus `verdict`, `entry_bracket` and `confidence`. The report renders these as the model's read.
- **Hard gates only:** a closed or suspended market blocks analysis entirely; a LONG/SHORT without a valid `entry_bracket` is downgraded to `NO TRADE`; the model may not output stops, targets, R:R or position size.
- The panel under the chart is an **evidence panel**, not a readiness gate — it shows ATR per timeframe, range edges and where price sits in each range, and calls no model.
- Tunable: `OHLC_BARS` sets how many closed bars each timeframe contributes.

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
