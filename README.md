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
- **The app supplies bars. The model computes everything.** No trend, slope, momentum, range verdict, ATR, pivot list, swing point or level is calculated anywhere in the app. On every check the model receives:
- **Real-move swing tagging.** Every timeframe also carries a REAL MOVES table. The app tags where the real moves ended so the model never invents a pivot price:
  - a move counts only if it travels **1.5 x** the timeframe's normal bar range (ATR over the same bars the model is given) — no percentages, so it works identically on EURUSD and Bitcoin;
  - at most **8** turns are kept, smallest moves pruned first, and highs and lows strictly alternate so a ladder is always readable;
  - every turn is priced on the **wick** (that bar's high or low), never the close, and carries its bar time;
  - the model must **copy those prices verbatim** — it may not round, re-derive or invent a pivot. `pivot_rule` describes the selection rule in its own words.
  - Measured across 20 markets x 25 random windows: M5 and M1 yield 8 turns, H1 about 4–6; **18%** of H1 windows are too flat to produce a ladder and the table says so instead of inventing one.
  - The **ladder** (are highs stepping up, lows stepping up?) is reported as fact. A stalled ladder is a warning that lowers confidence, never a veto — measured band-holding was only ~10–30%, so it cannot justify blocking.
  - the raw OHLC of every timeframe as closed bars — **H1 (24 bars ≈ 1 day), M5 (96 bars ≈ 1 session), M1 (40 bars ≈ 40 min)** — time, open, high, low, close only, and
  - a composited chart image for shape, wicks and rhythm.
- The model finds its own pivots, states the rule it used, computes its own ATR, derives trend from its own pivots, and names the price where its structure breaks. It returns them in the response: `pivots[]`, `pivot_rule`, `atr`, `trend_read`.
- The prompt requires **at least two pivots with concrete prices and times**, and requires `trend_read` and `momentum` to refer back to them. If it cannot find two defensible pivots it must return `NO TRADE`.
- **Trend guard.** In a confirmed trend, price sitting at the extreme edge of the window is normal continuation, not exhaustion. The prompt forbids NO TRADE on "price is at the top/bottom of its range" or "looks extended" during a trend. Measured rationale: in strong H1 uptrends price sits in the top 20% of a 24-bar window **93%** of the time and of a 100-bar window **78%**; the next 24h is a coin flip (48-49%) either way, so an extension veto has no evidential basis at any window length.
- **Hard gates only** — the things a model should not be allowed to override: a closed or suspended market blocks analysis; a LONG/SHORT without a valid `entry_bracket` is downgraded to `NO TRADE`; no stops, targets, R:R or position size may be returned.
- The panel under the chart reports **payload facts only** (how many bars of each timeframe are being sent) and never a computed indicator.
- Tunable: `OHLC_BARS` sets how many closed bars each timeframe contributes. Raising H1 is the cheapest way to give the model more structure to read.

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
