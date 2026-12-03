# Chart Agent

Chart → trade plan. A single-page app that reads live Deriv candles, decides the
trend from the regression slope of each timeframe, sends the chart plus that slope
trend to a model, and renders the trade plan.

## Layout

Everything sits at the repository root, except the two functions in `api/`, which
Vercel requires to be in that folder.

| Path | What it is |
|---|---|
| `index.single.html` | The readable source of the whole frontend (markup, CSS and script in one file). Edit this. |
| `index.html`, `app.css`, `app0.js` … `app4.js` | Generated from the source by `build_assets.py`. These are the files the browser loads. None is larger than 28 KB. |
| `api/analyze.mjs` | Serverless function that calls the model. Reads `GEMINI_API_KEY` and `OPENROUTER_API_KEY` from the environment. |
| `api/deriv.mjs` | Serverless function that relays requests to the Deriv API. |
| `vercel.json` | Build settings: no build step, the repository root is the static output. |
| `MANIFEST.sha1` | SHA1 of the generated files. |

## Editing

1. Edit `index.single.html`.
2. Regenerate the split files:

   ```
   python3 build_assets.py
   ```

3. Commit the source and the generated files together.

The splitter cuts the script only at top-level statement boundaries, so every
piece parses on its own. It runs `node --check` on each piece and refuses to
write one that does not parse.

## Deploying

The repository deploys to Vercel as it is: no build command, output directory
`.`, and the two functions under `api/`.

1. Push this repository to GitHub.
2. In Vercel, import it, or connect it to the existing `chart-agent` project.
3. Set `GEMINI_API_KEY` and `OPENROUTER_API_KEY` for the Production environment.
4. The existing `chart-agent` project has "create deployments for pushes" turned
   off. Turn it on under Settings → Git, or deploy from the CLI with
   `vercel --prod`.

The functions need Node 22 or newer. The daily-candle fetch uses the global
`WebSocket`; on older Node it is skipped and the rest of the app works.

For local work on the functions, run `vercel dev` in the repository root.

## Why the frontend is split

An earlier deployment uploaded the frontend as one 125 KB `index.html`. That
payload was damaged in transit: a stray `}` appeared at byte 54,648, which is a
JavaScript syntax error, so the page never loaded. Keeping every file small means
a damaged upload can no longer take the whole page down, and the SHA1 manifest
makes any mismatch visible.
