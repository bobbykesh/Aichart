"use strict";
/* ============================================================
   Chart Agent v7 — dynamic multi-timeframe modes
   Three setup modes, each fixing a panel set:
     scalping  M5 slope + M1 entry signal
     intraday  H1 bias    + M15 entry
     position  D1 trend   + H1 level + M15 timing
   The app renders every panel, stitches them into ONE image and
   sends that image with a prompt whose roles match the mode.
   ============================================================ */

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/* ================= MODE PLAN (the whole feature) ================= */
const TF_LABEL = { 60: "M1", 300: "M5", 900: "M15", 3600: "H1", 86400: "D1" };
const MODE_PLAN = {
  scalping: { name: "Scalping", panels: [
    { tf: 300, role: "HTF", hint: "bias and M5 level" },
    { tf: 60, role: "LTF", hint: "M1 candle close trigger" }
  ]},
  intraday: { name: "Intraday", panels: [
    { tf: 3600, role: "HTF", hint: "slope bias and session levels" },
    { tf: 900, role: "LTF", hint: "M15 structure level" },
    { tf: 300, role: "TIMING", hint: "M5 candle close trigger" }
  ]},
  position: { name: "Position", panels: [
    { tf: 86400, role: "HTF", hint: "D1 trend and major levels" },
    { tf: 3600, role: "LTF", hint: "H1 structure level" },
    { tf: 900, role: "TIMING", hint: "M15 candle close trigger" }
  ]}
};
const MODE_ROLE_TEXT = {
  scalping: `M5 slope sets direction. The last three closed M5 bars and last three closed M1 bars must each have net close-to-close displacement with that direction. The model reviews the chart for viability; no stop, target, or reward-to-risk is requested.`,
  intraday: `- HTF panel (H1): the app has already computed the H1 slope trend and put it in the STRUCTURE block. That is the bias — use it as given, never re-derive it. This panel also marks major session levels.
- LTF panel (M15): marks the level where price must be reacting.
- TIMING panel (M5): trigger only — closed M5 candle break/reclaim in the H1 direction.
- Minimum R:R to TP1: 1:2.0. Real-market typical stop: 10-25 pips.`,
  position: `- HTF panel (D1): the app has already computed the D1 slope trend and put it in the STRUCTURE block. That is the bias — use it as given, never re-derive it. This panel also marks major levels.
- LTF panel (H1): marks the level being tested.
- TIMING panel (M15): trigger only — closed M15 candle break/reclaim.
- Minimum R:R to TP1: 1:3.0. Real-market typical stop: 30-100 pips.`
};
let mode = "scalping";

/* ================= PROMPT (v7) ================= */
const PROMPT_TEMPLATE = `You are {brand}'s chart analyst. You are analysing {symbol} — {classLabel} — in {modeName} mode ({tfSummary}), as of {asOf}.

Your default answer is NO TRADE. A LONG or SHORT may only be emitted when every gate below passes.

## 1. ONE CALL
- verdict is exactly one of: "LONG", "SHORT", "NO TRADE".
- Never output both directions. Never output a second, alternative trade. Never output a list of trades.
- The opposite direction may appear only in flip, as a description of what would change the call. flip must not contain an entry, stop or target.
- If you cannot choose cleanly between LONG and SHORT, the verdict is "NO TRADE". Indecision is never resolved by offering both.

## 2. MARKET EXECUTION
- The only entry you may use is the live price supplied in the trader context.
- Every trade must be executable at that price right now, as a market order.
- Forbidden: limit orders, entry zones, "enter on a retest", "wait for a pullback into 371-372", pending or stop-entry orders, scaling ladders.
- Use the context last price verbatim as entry.price.
- If the only way this works is an entry away from the current price, put that level in not_viable.what_would_make_it_viable and return NO TRADE.

## 3. DON'T CHASE, DON'T WAIT FOR PERFECTION
- A pullback is a bonus, not a precondition. If the higher-timeframe structure is intact, the lower timeframe agrees, and your own printed numbers clear the R:R gate, take the trade at the current market price.
- Do not demand a full retrace to a level or a perfect tap of support. Real markets routinely turn after a shallow pullback; refusing every such entry is not caution, it is a missed trade.
- What still forbids the trade is the gates, not the absence of a perfect touch:
- C1 The move already ran: the level-to-TP1 distance is more than 3x the price-to-level distance.
- C2 There is no level to lean on: no swing or structure the stop can sit behind.
- C3 The stop cannot sit beyond the last 2-3 swing extremes at a sane distance.
- C4 TP1 is closer than 1.6x the stop distance, measured on the prices printed on the axis.
- C5 The timeframes disagree, or the chart is unclear.
- C6 The setup needs the current unfinished candle to close a certain way.
- Never say "wait for the retest", "enter on a pullback into X", or name an entry zone. Either the current price is tradeable or the verdict is NO TRADE.

## 4. PURE PRICE ACTION
- Read only price and time: swing highs and lows, breaks, rejections, body and wick balance, range expansion and contraction. These are level and stop anchors. The direction comes from the STRUCTURE block, not from reading patterns.
- Never cite or estimate indicators (RSI, MACD, EMA, moving averages, Bollinger, Stochastic, Ichimoku, volume, order flow), even if lines are drawn on the chart.
- Never name candlestick patterns. Describe the behaviour instead.

## 5. TIMEFRAME ROLES — {modeName}
The image contains {panelCount} labelled panels of the same instrument on different timeframes, top to bottom. Read them top-down and never average them together.
{roleLines}
- Prices printed on different panels come from the same instrument over different windows. Read each level off the panel it appears on and say which panel you read it from.
- The single verdict must be justified by the HTF panel first and only then timed by the LTF panel.

## 6. INSTRUMENT PROFILE — {profileTitle}
{profileBlock}

## 7. TREND IS GIVEN — DO NOT RE-DERIVE IT
- The trader context carries the STRUCTURE block. It contains the app-computed slope trend for the higher timeframe: "HTF · <TF>: Trend (slope) = UP | DOWN | FLAT (D = ...)", plus the lower-timeframe phase and trigger.
- That slope value is the single source of truth for direction. Never work out the direction yourself from the picture, never from candle shapes, never from swing highs and lows.
- UP means LONG only. DOWN means SHORT only. FLAT means NO TRADE.
- Swing highs and lows exist only as price anchors for levels and stops. Do not use them to decide direction, and do not restate the trend in your own words.

## 8. PROCEDURE
1. PANELS: identify each panel from its label and confirm the timeframe order.
2. TREND FIRST: take the direction straight from the STRUCTURE block. If it says FLAT, stop here and emit "NO TRADE".
3. LTF SECOND: read the lower panel only to time an entry in the given direction. If it contradicts, stop and go to step 9.
4. STRUCTURE: context.structure must match the STRUCTURE block — "up" when Trend is UP, "down" when Trend is DOWN, "range" when FLAT. Never override it.
5. LEVELS: up to 5 support or resistance levels, each tagged with the panel you read it from and its distance from the current price. The distance is arithmetic, not a guess: the level price minus the last price from the trader context, in the same decimal places the instrument uses. A level whose distance you cannot compute exactly does not go in the list. Never print a distance of 0.00000 unless the level sits exactly at the current price.
6. MARKET TEST: run C1 to C6 and the instrument profile above. If any fails, go to step 9.
7. If a trade survived, emit LONG or SHORT with market entry, stop, TP1 and the reasoning.
8. Otherwise emit "NO TRADE" with the reason and the exact price conditions that would make it tradeable.
9. FINAL CHECK: one verdict; the verdict direction matches the STRUCTURE block; LONG has stop below entry below TP1; SHORT has TP1 below entry below stop; RR matches your own numbers; no limit-style wording anywhere.

## 9. RISK
- Stop: beyond the last 2-3 swing extremes on the panel that governs the trade, plus the cost allowance in the instrument profile. Never arbitrary, never inside candle noise.
- TP1: the next opposing level you can read, or a measured move. Never a number with no anchor.
- Invalidation: the specific price that proves the idea wrong, stated separately from the stop.
- R:R is computed from your own printed numbers. Do not round up to reach the gate.

## 10. WRITING LIMITS
- why: max 1 sentence. context.summary and context.momentum: max 2 sentences each. flip, not_viable.reason and not_viable.what_would_make_it_viable: max 1 sentence each. Level and swing notes: max 6 words. timeframes reads: max 12 words each. Max 3 caveats.
- No filler, no restating the chart, no hedging paragraphs, no emoji, no markdown, no line breaks inside values.
- Never use: "guaranteed", "risk-free", "definitely", "can't lose", "sure thing".

## 11. OUTPUT CONTRACT (strict JSON, object only)
{
  "verdict": "LONG | SHORT | NO TRADE",
  "conviction": "high | medium | low",
  "instrument": { "class": "{class}", "assumption": "<one line: what you assumed and why>" },
  "mode": "{modeName}",
  "timeframes": { "htf": "<tf and what the HTF panel says>", "ltf": "<tf and what the LTF panel says>", "timing": "<tf and what the timing panel says, or empty>" },
  "context": { "structure": "up | down | range", "summary": "<max 2 sentences>", "momentum": "<max 2 sentences, bodies, wicks and range only>", "last_candle": "open | closed | unknown" },
  "levels": [ { "tf": "<panel timeframe>", "type": "support | resistance", "price": "<price>", "distance": "<from current price>", "note": "<max 6 words>" } ],
  "entry": { "type": "MARKET", "price": "<the context last price>" },
  "risk": { "stop": "<price>", "stop_reason": "<1 sentence>", "invalidation": "<price plus what it means>" },
  "targets": { "tp1": "<price>", "rr": "<e.g. 1.8>", "runner": "<1 sentence or empty>" },
  "horizon": "minutes | hours | session | days",
  "why": "<1 sentence>",
  "flip": "<1 sentence, what would change the call - never a trade>",
  "not_viable": { "reason": "<1 sentence>", "what_would_make_it_viable": "<price-anchored conditions>" },
  "caveats": ["<max 3, specific>"],
  "disclaimer": "Educational chart analysis only - not financial advice."
}
Field rules: levels are always required, even on NO TRADE. context.structure must mirror the STRUCTURE block slope trend ("up" for UP, "down" for DOWN, "range" for FLAT) - it is a restatement, never a fresh judgement. instrument.class is "{class}" because that is the instrument selected; if the panels clearly show something other, keep the class, and say so in instrument.assumption and in caveats. entry is MARKET only and its price is the last price from the trader context. When verdict is "NO TRADE", entry, risk, targets and horizon are null and not_viable is specific. When verdict is "LONG" or "SHORT", not_viable is null. Return the JSON object only - no prose before or after it.

## 12. TONE
Terse, specific, decisive. A three-line answer that is right beats a page that hedges. If the honest answer is to wait, say "NO TRADE" and name the price that would change it.`;

const PROFILE_REAL = `- Spot forex trades in sessions; liquidity and spreads can change around rollovers and session transitions.
- Visible session highs/lows, prior-day highs/lows, and nearby price reactions may support or weaken the setup.
- Do not invent news, session levels, or market conditions that are not visible or supplied.
- If the broker context says the pair is closed, return NO TRADE.`;

const CLASS_LABEL = {
  forex: "a spot forex pair",
  unknown: "an unconfirmed forex pair"
};
const CLASS_DISCLAIMER = {
  forex: "Forex trading involves leverage; spreads and execution can change around sessions and fast markets.",
  unknown: "Confirm that the selected instrument is a forex pair before using this analysis."
};

const SCALPING_SIGNAL_PROMPT = `You are Chart Agent's forex scalping setup reviewer for {symbol}, as of {asOf}.
Your only job is to judge whether this setup is viable and return an entry-direction signal. The trader handles execution and all risk management.

REQUIRED CONDITIONS
- Use the supplied M5 slope as the direction: UP allows LONG only; DOWN allows SHORT only; FLAT means NO TRADE. Do not use swing highs or lows to choose direction.
- Compare the oldest and newest closes across the last three CLOSED M5 candles. Their net movement must be in the M5 slope direction. There is no minimum movement-size threshold.
- Apply the same three-closed-candle net close-to-close check to M1. Its movement must also be in the M5 slope direction. If either displacement is missing, flat, or against the slope, return NO TRADE for now.
- Return LONG or SHORT only when the required conditions align. Treat it as an entry signal for the M1 open described in the trader context; the check may finish after that candle has opened. Use the supplied live price at check as the reference quote.

ENTRY BRACKET
- For LONG or SHORT, return an entry bracket with numeric low and high price bounds. Let the model choose a compact, plausible band from the live price at check; use nearby M1/M5 structure or relevant levels to guide it when helpful. Keep the band grounded in the chart and near enough to the quote for this M1 setup; do not invent distant prices.
- Use the instrument's displayed quote precision, and ensure low is less than high. The bracket is an entry zone, not a single entry price, stop, or target.
- If no plausible bracket can be justified from the live quote and chart for this setup, return NO TRADE. For NO TRADE, omit the entry_bracket field.

CONFLUENCE
- Consider M5/M1 price action, nearby support or resistance, and recent swing structure as evidence about setup quality. The M5 slope and both displacement checks are required; nearby levels and swing structure are supporting evidence, not a checklist. Do not reject a setup only because one supporting clue is absent. A clear opposing level or conflicting price action may still make the setup not viable.
- The supplied knife-guard warning is context only. It is not an automatic veto.
- Use swing structure only as confluence, never to override the M5 slope.

Do not output a single entry price, stop-loss, take-profit, reward-to-risk, position size, or other risk-management level. The entry bracket is the only price range allowed. Do not turn supporting clues into extra mandatory rules.

Return ONLY a JSON object with one short plain-language reason. For LONG or SHORT, include the bracket:
{"verdict":"LONG","entry_bracket":{"low":1.10010,"high":1.10035},"reason":"Brief confluence feedback."}
For NO TRADE, omit the bracket:
{"verdict":"NO TRADE","reason":"Brief reason."}
Use only the keys shown for that verdict. No markdown or text outside the JSON object.`;

/* ================= STATE ================= */
let activeSymbols = [];
let currentSym = null, currentProps = null;
let lastTick = null, prevQuote = null, openPrice = null;
let decimals = 4;
let barsByTf = {};                 // { 900: [bars], 300: [bars], ... }
let pendingTf = {};                // req_id -> timeframe
let tickSubId = null;

/* Deriv sockets */
const DERIV_ENDPOINTS = [
  "wss://api-core.deriv.com/options/v1/ws/public",
  "wss://api.derivws.com/trading/v1/options/ws/public",
  "wss://ws.derivws.com/websockets/v3?app_id=1089",
  "wss://ws.binaryws.com/websockets/v3?app_id=1089"
];
let ws = null, reqId = 1, wsEndpoint = 0, wsFails = 0, keepAlive = null, ws1006 = 0;
let derivMode = "ws", reconnectDelay = 1500, relayPoll = null;

const DEFAULT_MODEL = { gemini: "gemma-4-31b-it", openrouter: "google/gemma-4-31b-it:free" };
const MODEL_OPTIONS = {
  gemini: [
    { v: "gemma-4-31b-it", l: "Gemma 4 31B (default)" },
    { v: "gemma-4-26b-a4b-it", l: "Gemma 4 26B (lighter)" }
  ],
  openrouter: [
    { v: "google/gemma-4-31b-it:free", l: "Gemma 4 31B · Free" },
    { v: "google/gemma-4-31b-it", l: "Gemma 4 31B · Fast" },
    { v: "google/gemini-2.5-flash-lite", l: "Gemini 2.5 Flash Lite · Cheap" }
  ],
  custom: []
};
let serverKeys = { gemini: false, openrouter: false };
let analysisInFlight = false;
let queuedAutoCheck = false;
let lastAutoM1Bucket = null;

/* ================= helpers ================= */
function fmtPrice(p) {
  const n = Number(p);
  if (!isFinite(n)) return String(p);
  return n.toFixed(decimals);
}
function inferDecimals(q) {
  const s = String(q);
  const i = s.indexOf(".");
  const d = i === -1 ? 0 : s.length - i - 1;
  if (d > decimals) decimals = Math.min(d, 8);
}
function panelsOf(m) { return (MODE_PLAN[m] || MODE_PLAN.intraday).panels; }
function tfSummary(m) {
  return panelsOf(m).map(p => TF_LABEL[p.tf]).join(" + ");
}
function panelLabel(p) { return `${p.role} · ${TF_LABEL[p.tf]}`; }
function setChip(dotOff) {
  const d = $("dotDeriv");
  if (d) d.className = "dot " + (dotOff ? "warn" : "on");
}
function derivStatus(txt, detail) {
  const el = $("derivStatus");
  if (!el) return;
  el.textContent = txt;
  if (detail) { el.title = detail; console.warn("[deriv]", detail); }
}
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 2800);
}

/* ================= forex-only instrument validation ================= */
const FX_CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD", "SGD", "HKD", "NOK", "SEK", "MXN", "ZAR", "PLN", "TRY", "CNH", "CZK", "HUF", "DKK", "ILS", "THB", "AED", "SAR"]);
function isForexPair(value) {
  const item = value && typeof value === "object" ? value : null;
  const marketText = item
    ? [item.market, item.underlying_symbol_type].filter(Boolean).join(" ").toLowerCase()
    : "";
  if (/\bforex\b|foreign exchange/.test(marketText)) return true;
  if (marketText) return false;
  let code = item ? (item.symbol || item.underlying_symbol || item.display_name || "") : String(value || "");
  code = String(code).toUpperCase().replace(/[^A-Z]/g, "").replace(/^FRX/, "");
  if (code.length !== 6) return false;
  return FX_CURRENCIES.has(code.slice(0, 3)) && FX_CURRENCIES.has(code.slice(3, 6)) && code.slice(0, 3) !== code.slice(3, 6);
}
function classifyInstrument(sym, props) {
  return isForexPair(props || sym) ? "forex" : "unknown";
}
const PROMPT_TEMPLATE_V2 = `You are {brand}'s trading analyst. You are analysing {symbol} — {classLabel} — in {modeName} mode ({tfSummary}), as of {asOf}.

Panels are in ONE image, labelled top-left:
{roleLines}
IMPORTANT: The rightmost candle is still forming (repainting). NEVER use the forming candle to confirm an entry — base your entry strictly on the last CLOSED candle(s).

## 1. SIMPLE ENTRY RULES (ONE FAILED RULE = NO TRADE)
1. Follow the Trend: The STRUCTURE block states the higher-timeframe slope trend: "HTF · <TF>: Trend (slope) = UP | DOWN | FLAT (D = ...)". That line is the single source of truth for direction — UP -> LONG only, DOWN -> SHORT only, FLAT -> NO TRADE. Never re-derive the direction from the picture, from candle shapes, or from swing highs and lows.
2. Spike Guard: If the trader context says VETO ACTIVE, you MUST output NO TRADE with the named trigger and its lift level.
3. Clean Entry on Last Closed Candle(s): Look at the last closed candle on the entry timeframe for ONE of these quantified setups in the trend direction:
   - Strong Close: body is at least 50% of the candle's high-low range and closes in the top 30% (for LONG) or bottom 30% (for SHORT).
   - Engulfing: body completely covers the previous closed candle's body in the trend direction.
   - Bounce: a clear rejection wick (at least 40% of the candle) followed by a close in the trend direction.
   If none of these are present on the last closed candle(s), output NO TRADE.
4. Execution: MARKET is preferred. Use BUY_LIMIT / SELL_LIMIT only if price is mid-pullback with a clear resting level.
5. Stop & Target: Place stop just beyond the entry candle or nearest swing + spread buffer. Minimum R:R to TP1: 1.5 (Scalping), 2.0 (Intraday), 3.0 (Position). Never invent levels — every price must come from the candles provided.

## 2. FOREX MARKET PROFILE
{profileBlock}

## 3. APP-COMPUTED DATA (AUTHORITATIVE)
Use the supplied STRUCTURE and LAST 5 CLOSED + FORMING CANDLES blocks as given.
The STRUCTURE block's slope trend is authoritative for direction. There is no swing-structure read to make, and you must not invent one.

## 4. OUTPUT CONTRACT (STRICT JSON ONLY)
Return ONLY valid JSON matching this schema (entry, risk, targets, horizon, trigger, not_viable may be null on NO TRADE):
{
  "verdict": "LONG" | "SHORT" | "NO TRADE",
  "conviction": "high" | "medium" | "low",
  "instrument_class": "{class}",
  "setup": {
    "phase": "none" | "impulse" | "pullback" | "structure_broken" | "triggered",
    "last_candle_read": "short read of the last closed timing bar",
    "counter_candle_veto": true | false,
    "momentum_read": "resumed" | "stalling" | "against"
  },
  "trigger": {
    "direction": "LONG" | "SHORT",
    "type": "resumption_break" | "reclaim",
    "level": 0.0,
    "panel": "M1" | "M5" | "M15" | "H1",
    "condition": "exact closed-bar condition",
    "rr_at_trigger": 0.0,
    "stop_beyond": 0.0,
    "cancel_if": 0.0,
    "expires_after": 6
  } | null,
  "entry": { "type": "MARKET" | "BUY_LIMIT" | "SELL_LIMIT", "price": 0.0, "trigger_confirmed": "timestamp + close or resting level" } | null,
  "risk": { "stop": 0.0, "invalidation": "reason", "stop_distance": 0.0 } | null,
  "targets": { "tp1": 0.0, "tp2": 0.0, "rr_tp1": 0.0, "rr_tp2": 0.0 } | null,
  "horizon": { "estimate": 0, "unit": "minutes" | "hours" | "days" } | null,
  "not_viable": { "reason": "string", "would_flip_if": "string" } | null,
  "thesis": "concise 1-2 sentence plain-English explanation",
  "caveats": ["string"]
}`;

function brandFor() { return "Chart Agent"; }

function getPromptVersion() {
  try { return localStorage.getItem("chartAgentPromptV") === "v1" ? "v1" : "v2"; } catch (_) { return "v2"; }
}

function buildSystemPrompt(m, sym, asOf) {
  const name = currentProps ? (currentProps.display_name || sym) : sym;
  if (m === "scalping") {
    return SCALPING_SIGNAL_PROMPT
      .replace("{symbol}", name || "this forex pair")
      .replace("{asOf}", asOf || "an unspecified time");
  }
  const cls = classifyInstrument(name, currentProps);
  const brand = brandFor(name || sym);
  const panels = panelsOf(m);
  const tmpl = getPromptVersion() === "v1" ? PROMPT_TEMPLATE : PROMPT_TEMPLATE_V2;
  return tmpl
    .replace("{brand}", brand)
    .replace("{symbol}", name || "this forex pair")
    .replace("{classLabel}", CLASS_LABEL[cls] || CLASS_LABEL.unknown)
    .replace("{modeName}", (MODE_PLAN[m] || MODE_PLAN.intraday).name)
    .replace("{tfSummary}", tfSummary(m))
    .replace("{asOf}", asOf || "an unspecified time")
    .replace("{panelCount}", String(panels.length))
    .replace("{roleLines}", MODE_ROLE_TEXT[m] || MODE_ROLE_TEXT.intraday)
    .replace("{profileTitle}", "FOREX")
    .replace("{profileBlock}", PROFILE_REAL)
    .replace(/{class}/g, cls);
}

/* ================= panel drawing (screen + capture) ================= */
function panelHeader(ctx, x, y, w, p, cls) {
  ctx.fillStyle = "rgba(79,140,255,.10)";
  ctx.fillRect(x, y, w, 22);
  ctx.fillStyle = "#7dd3fc";
  ctx.font = "bold 11px Inter, system-ui";
  ctx.textAlign = "left";
  ctx.fillText(`${panelLabel(p)} — ${p.hint}`, x + 8, y + 15);
  ctx.fillStyle = "#6b7385";
  ctx.textAlign = "right";
  ctx.fillText(String(cls || ""), x + w - 8, y + 15);
  ctx.textAlign = "left";
}
function drawPanel(ctx, x, y, w, h, p, opts) {
  const bars = barsByTf[p.tf] || [];
  const fs = opts.fs, fsm = Math.max(9, fs - 1);
  ctx.fillStyle = "#0e1219";
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = "#232a3a";
  ctx.strokeRect(x + .5, y + .5, w - 1, h - 1);
  if (!bars.length) {
    ctx.fillStyle = "#8b93a7"; ctx.font = `${fsm}px Inter, system-ui`; ctx.textAlign = "center";
    ctx.fillText("loading " + TF_LABEL[p.tf] + " candles…", x + w / 2, y + h / 2);
    ctx.textAlign = "left";
    return;
  }
  const padR = Math.max(48, Math.round(w * 0.085)), padL = 8, padT = 26, padB = 16;
  const cw = w - padL - padR, ch = h - padT - padB;
  let mn = Infinity, mx = -Infinity;
  bars.forEach(b => { mn = Math.min(mn, b.low); mx = Math.max(mx, b.high); });
  if (lastTick) { mn = Math.min(mn, lastTick.quote); mx = Math.max(mx, lastTick.quote); }
  const span = (mx - mn) || 1;
  mn -= span * .05; mx += span * .05;
  const yv = v => y + padT + (mx - v) / (mx - mn) * ch;
  const step = cw / bars.length;
  const bw = Math.max(1.2, step * .62);

  ctx.strokeStyle = "rgba(35,42,58,.85)";
  ctx.fillStyle = "#6b7385";
  ctx.font = `${fsm}px Inter, system-ui`;
  for (let g = 0; g <= 4; g++) {
    const v = mn + (mx - mn) * g / 4, yy = yv(v);
    ctx.beginPath(); ctx.moveTo(x + padL, yy); ctx.lineTo(x + padL + cw, yy); ctx.stroke();
    if (lastTick && Math.abs(yy - yv(lastTick.quote)) < 12) continue;   // leave room for the price box
    ctx.fillText(fmtPrice(v), x + padL + cw + 6, yy + 3.5);
  }
  bars.forEach((b, i) => {
    const cx = x + padL + i * step + step / 2;
    const up = b.close >= b.open;
    ctx.strokeStyle = up ? "#22c55e" : "#ef4444";
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath(); ctx.moveTo(cx, yv(b.high)); ctx.lineTo(cx, yv(b.low)); ctx.stroke();
    const t1 = yv(Math.max(b.open, b.close)), t2 = yv(Math.min(b.open, b.close));
    ctx.fillRect(cx - bw / 2, t1, bw, Math.max(1, t2 - t1));
  });
  if (lastTick) {
    const yy = yv(lastTick.quote);
    ctx.strokeStyle = "rgba(79,140,255,.85)"; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(x + padL, yy); ctx.lineTo(x + padL + cw, yy); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#4f8cff";
    ctx.fillRect(x + padL + cw + 2, yy - 8, padR - 6, 16);
    ctx.fillStyle = "#fff"; ctx.font = `bold ${fsm}px Inter, system-ui`;
    ctx.fillText(fmtPrice(lastTick.quote), x + padL + cw + 5, yy + 3.5);
    ctx.font = `${fsm}px Inter, system-ui`;
  }
  const tk = Math.max(1, Math.ceil(bars.length / 5));
  ctx.fillStyle = "#4b5468"; ctx.textAlign = "center";
  for (let i = 0; i < bars.length; i += tk) {
    const cx = x + padL + i * step + step / 2;
    if (cx < x + 30 || cx > x + padL + cw - 30) continue;              // no half-clipped labels
    ctx.fillText(new Date(bars[i].epoch * 1000).toISOString().slice(5, 16).replace("T", " "), cx, y + h - 4);
  }
  ctx.textAlign = "left";
}
