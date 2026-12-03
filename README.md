# Chart Agent — Forex Scalping Signals

A single-page forex chart monitor. It displays M5 and M1 candles, computes the M5 slope and the latest three-closed-candle net displacement for both timeframes, and asks an AI model whether the setup is viable.

## Current scope

- The market picker returns forex pairs only.
- Scalping is the active strategy: M5 sets direction; M5 and M1 three-candle displacement must align with that direction.
- The model weighs visible price action, nearby support/resistance, recent swing structure, and the app's knife-guard warning. The required momentum checks must pass; supporting confluence is not an all-items checklist.
- The model returns `LONG`, `SHORT`, or `NO TRADE` with a short reason. `LONG` and `SHORT` include an entry-price bracket chosen from the live quote, guided by nearby chart structure when useful; `NO TRADE` has no bracket. Stops, targets, reward-to-risk, position size, and other risk-management levels remain outside the model.
- Automatic AI checks run on each new M1 candle while the page is open. A response can arrive after that candle's opening tick, and repeated checks use provider quota/credits. The **Check now** button remains available for a manual check.
- Intraday and Position remain in the code for later work, but their UI buttons are disabled.

## Layout

Everything sits at the repository root except the two Vercel functions in `api/`.

| Path | What it is |
|---|---|
| `index.single.html` | Authoritative frontend source (markup, styles and script). Edit this. |
| `index.html`, `app.css`, `app0.js` … | Generated browser assets. |
| `build_assets.py` | Splits the source into small, syntax-checked browser assets and writes `MANIFEST.sha1`. |
| `api/analyze.mjs` | Serverless AI relay. Reads `GEMINI_API_KEY` and `OPENROUTER_API_KEY` from the environment. |
| `api/deriv.mjs` | Serverless live-data relay; its market list is filtered to forex pairs. |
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
