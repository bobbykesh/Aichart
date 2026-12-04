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
- **Real-move turn tagging + displacement.** Every timeframe carries a turning-point table. The app tags where real moves ended so the model never invents a pivot price:
  - a turn is listed if the move into it travelled **1 x** that timeframe's normal bar range (ATR over the same bars). Measured: floors of 0.75, 1.0 and 1.25 produce **identical** lists, so 1.0 is the least destructive setting; only 1.5 begins deleting real turns.
  - **every** qualifying turn is listed, up to 20; if a window produces more, the table says so explicitly rather than silently dropping rows
  - highs and lows strictly alternate, so the sequence is readable as a ladder
  - every turn is priced on the **wick** (that bar's high or low), never the close, and carries its bar time
  - the model must **copy those prices verbatim** — it may not round, re-derive or invent a pivot
- **Direction comes from H1 and nothing else.** The `H1 DIRECTION` line is the single authority:
  - built from the H1 displacement (last two highs and last two lows, in normal-bar units): PROGRESSIVE UP → UP, PROGRESSIVE DOWN → DOWN
  - when the ladder is not decisive, a fallback uses the net H1 move: ≥ +1 normal bar → `UP (lean)`, ≤ −1 → `DOWN (lean)`, otherwise `NONE`
  - `NONE` means no trade in either direction. A lean is tradeable at reduced confidence.
  - **M5 and M1 carry no direction read at all.** They keep their turning-point tables for timing only, and may refuse a setup but can never set, soften or reverse direction. A setup disagreeing with H1 is NO TRADE regardless of how the M5 looks.
  - Measured on 819 H1 windows (24 bars): clean ladder 26%, lean 57%, `NONE` **17%** — so the gate sits out roughly one check in six, and only when H1 is genuinely going nowhere.
  - A whole-window straight-line ratio was tried and rejected: it peaks at **0.26** on M5, so M5 would read as a range almost permanently. This is why the read lives on H1 and uses between-turn displacement.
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
