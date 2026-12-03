const SCALPING_SIGNAL_PROMPT = `You are Chart Agent's real-market scalping setup reviewer for {symbol} — {classLabel} — as of {asOf}.
Your only job is to judge whether this setup is viable and return an entry-direction signal. The trader handles execution and all risk management.

MARKET PROFILE — {profileTitle}
{profileBlock}

REQUIRED CONDITIONS
- Use the supplied M5 slope as the direction: UP allows LONG only; DOWN allows SHORT only; FLAT means NO TRADE. Do not use swing highs or lows to choose direction.
- Compare the oldest and newest closes across the last FIVE CLOSED M5 candles. Divide that net movement by M5 ATR(14): UP at +0.25 ATR or more, DOWN at -0.25 ATR or less, FLAT in between. Apply the identical five-closed-candle, ATR-normalised check to M1.
- The M5 reading is the gate. It must align with the slope; if it is against the slope, or inside the noise band, return NO TRADE.
- The M1 reading is timing. If it aligns, the setup is clean. If it sits inside the noise band, timing is neutral and the setup may still stand. If it is against the slope by 0.25 ATR or more, return NO TRADE.
- A FLAT reading is inside the noise band and is never treated as "against the slope".
- The context also reports how many close-to-close steps inside the five bars went with the slope (for example 3 up of 4). Use it as strength of evidence, not as a separate gate.
- A short pullback inside a five-candle move that still aligns with the slope is normal trend behaviour. Do not describe it as a reversal.
- The app supplies a gate pre-check line. The slope always wins: if slope and displacement disagree, return NO TRADE and name the timeframe that disagreed.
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
let lastGatePaint = 0;

/* ================= helpers ================= */
function fmtPrice(p) {
  const n = Number(p);
  if (!isFinite(n)) return String(p);
  return n.toFixed(decimals);
}
function setDecimalsFor(props) {
  // Quote precision must follow the selected instrument: 5 for EUR/USD, 3 for
  // USD/JPY, 2 for Gold and the cash indices, 3 for BTC/USD, 5 for ETH/USD.
  const fromPip = props ? decimalsFromPip(props.pip_size) : null;
  if (fromPip !== null) { decimals = Math.min(fromPip, 8); return; }
  const last = props && (props.last_price !== undefined ? props.last_price : props.quote);
  const fromQuote = last === undefined || last === null ? null : (function (q) {
    const s = String(q); const i = s.indexOf(".");
    return i === -1 ? 0 : s.length - i - 1;
  })(last);
  decimals = fromQuote === null ? 5 : Math.min(fromQuote, 8);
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

## 2. INSTRUMENT PROFILE — {profileTitle}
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
    const sc = classifyInstrument(name, currentProps);
    const sm = classMeta(sc);
    return SCALPING_SIGNAL_PROMPT
      .split("{symbol}").join(name || "this instrument")
      .split("{asOf}").join(asOf || "an unspecified time")
      .split("{classLabel}").join(classLabelText(sc))
      .split("{profileTitle}").join(sm ? sm.profileTitle : "INSTRUMENT")
      .split("{profileBlock}").join(sm ? sm.profile : "Confirm the instrument type before using this analysis.");
  }
  const cls = classifyInstrument(name, currentProps);
  const meta = classMeta(cls);
  const brand = brandFor(name || sym);
  const panels = panelsOf(m);
  const tmpl = getPromptVersion() === "v1" ? PROMPT_TEMPLATE : PROMPT_TEMPLATE_V2;
  return tmpl
    .replace("{brand}", brand)
    .replace("{symbol}", name || "this instrument")
    .replace("{classLabel}", classLabelText(cls))
    .replace("{modeName}", (MODE_PLAN[m] || MODE_PLAN.intraday).name)
    .replace("{tfSummary}", tfSummary(m))
    .replace("{asOf}", asOf || "an unspecified time")
    .replace("{panelCount}", String(panels.length))
    .replace("{roleLines}", MODE_ROLE_TEXT[m] || MODE_ROLE_TEXT.intraday)
    .replace("{profileTitle}", meta ? meta.profileTitle : "INSTRUMENT")
    .replace("{profileBlock}", meta ? meta.profile : "Confirm the instrument type before using this analysis.")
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
function paintPanels(ctx, W, H, opts) {
  const panels = panelsOf(mode);
  const fs = Math.max(9, Math.round(W / 105));
  ctx.fillStyle = "#0b0e14"; ctx.fillRect(0, 0, W, H);
  const bannerH = Math.round(fs * 2.6);
  const cls = classifyInstrument(currentProps ? currentProps.display_name : currentSym, currentProps);
  const title = `${(currentProps && currentProps.display_name) || currentSym || "—"} · ${MODE_PLAN[mode].name} · ${tfSummary(mode)}`;
  ctx.fillStyle = "#e6e9f0"; ctx.font = `bold ${Math.round(fs * 1.25)}px Inter, system-ui`;
  ctx.textAlign = "left";
  ctx.fillText(title, 10, Math.round(fs * 1.7));
  ctx.fillStyle = "#8b93a7"; ctx.font = `${fs}px Inter, system-ui`;
  const stamp = lastTick && lastTick.epoch
    ? new Date(lastTick.epoch * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC · " + fmtPrice(lastTick.quote)
    : "waiting for ticks";
  ctx.textAlign = "right";
  ctx.fillText(`${cls} · ${stamp}`, W - 10, Math.round(fs * 1.7));
  ctx.textAlign = "left";
  const gap = Math.round(fs * 0.7);
  const ph = Math.floor((H - bannerH - gap * (panels.length - 1)) / panels.length);
  const slope = htfSlope();
  panels.forEach((p, i) => {
    const y = bannerH + i * (ph + gap);
    drawPanel(ctx, 0, y, W, ph, p, { fs, cls });
    // The HTF panel header states the app-computed slope trend, so the image
    // the model receives carries the same direction as the STRUCTURE text.
    panelHeader(ctx, 0, y, W, p, p.role === "HTF" ? `trend (slope): ${slope.label}` : "");
  });
}

/* ================= screen chart ================= */
// The single slope trend the UI reads: the legend under the chart and the
// label drawn on the image sent to the model. analyzeStructure() computes the
// same value from the same closed bars for the STRUCTURE line in the prompt.
function htfSlope() {
  const htf = panelsOf(mode)[0];
  const raw = barsByTf[htf.tf] || [];
  const closed = raw.length > 1 ? raw.slice(0, -1) : raw;
  return { tf: htf.tf, ...computeSlopeTrend(closed, 20) };
}
function drawChart() {
  const cv = $("liveChart");
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 900, H = cv.clientHeight || 340;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  paintPanels(ctx, W, H, {});
  // legend hint follows the HTF panel slope trend
  const slopeInfo = typeof computeSlopeTrend === "function" ? htfSlope() : { D: "none", label: "FLAT", tf: panelsOf(mode)[0].tf };
  const hint = $("structHint");
  if (hint) {
    const col = slopeInfo.D === "up" ? "#4ade80" : slopeInfo.D === "down" ? "#f87171" : "#a5b0c5";
    hint.innerHTML = `${TF_LABEL[slopeInfo.tf]} trend (slope): <b style="color:${col}">${esc(slopeInfo.label)}</b>`;
  }
}

/* ================= composite image for the model ================= */
function buildComposite() {
  const panels = panelsOf(mode);
  const W = 1280;
  const fs = 15;
  const bannerH = 42;
  const gap = 12;
  const ph = panels.length === 3 ? 330 : 430;
  const H = bannerH + panels.length * ph + (panels.length - 1) * gap;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  paintPanels(ctx, W, H, {});
  const dataUrl = cv.toDataURL("image/jpeg", 0.92);
  return { dataUrl, b64: dataUrl.split(",")[1], mime: "image/jpeg" };
}

/* ================= live data ================= */
function derivSend(payload) {
  payload.req_id = reqId++;
  try { ws.send(JSON.stringify(payload)); } catch (_) {}
  return payload.req_id;
}
function normalizeActiveSymbols(list) {
  if (!Array.isArray(list)) return [];
  list.forEach(s => {
    if (!s.symbol && s.underlying_symbol) {
      s.symbol = s.underlying_symbol;
      s.display_name = s.underlying_symbol_name || s.underlying_symbol;
    }
    s.market = s.market || s.underlying_symbol_type || "";
    if (s.is_tradable === undefined && s.exchange_is_open !== undefined)
      s.is_tradable = s.exchange_is_open === 1 && !s.is_trading_suspended;
  });
  return list.filter(isListedInstrument);
}
function groupOf(s) {
  const m = classMeta(assetClassOf(s));
  return m ? m.group : "";
}
function buildMarketSelect() {
  const sel = $("inst");
  if (!sel) return;
  const listed = activeSymbols.filter(isListedInstrument);
  sel.innerHTML = "";
  if (!listed.length) {
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "No markets available";
    empty.disabled = true;
    empty.selected = true;
    sel.appendChild(empty);
    derivStatus("No real markets returned by the feed");
    return;
  }
  // one optgroup per asset class, in a fixed order, sorted by display name
  ASSET_ORDER.forEach(key => {
    const meta = ASSET_CLASSES[key];
    const rows = listed
      .filter(s => assetClassOf(s) === key)
      .sort((a, b) => String(a.display_name || a.symbol).localeCompare(String(b.display_name || b.symbol)));
    if (!rows.length) return;
    const og = document.createElement("optgroup");
    og.label = `${meta.group} (${rows.length})`;
    rows.forEach(s => {
      const o = document.createElement("option");
      o.value = s.symbol;
      o.textContent = (s.display_name || s.symbol) + " (" + s.symbol + ")";
      og.appendChild(o);
    });
    sel.appendChild(og);
  });
  const prev = currentSym;
  const defaultPair = listed.find(s => /frxEURUSD/i.test(s.symbol || "") || /EUR\s*\/\s*USD/i.test(s.display_name || "")) || listed[0];
  const pick = listed.some(s => s.symbol === prev) ? prev : defaultPair.symbol;
  if (pick) { sel.value = pick; subscribeInstrument(pick); }
}
function subscribeInstrument(sym) {
  if (!sym) return;
  const selected = activeSymbols.find(s => s.symbol === sym) || sym;
  if (!isListedInstrument(selected)) { toast("That market isn't available in this build."); return; }
  currentSym = sym;
  currentProps = activeSymbols.find(s => s.symbol === sym) || null;
  setDecimalsFor(currentProps);
  lastTick = null; prevQuote = null; openPrice = null;
  barsByTf = {}; pendingTf = {};
  lastAutoM1Bucket = null;
  queuedAutoCheck = false;
  updateSignalPreview("WAITING", "Press Check now to have the model assess this chart.");
  setAutoStatus("Manual checks only — press Check now when you want a signal.");
  updateProps(); drawChart(); renderGatePanel();
  if (derivMode === "relay") { relayCandles(); relayPollTick(); return; }
  if (!ws || ws.readyState !== 1) { derivStatus("Connecting live prices…"); return; }
  if (tickSubId) { derivSend({ forget: tickSubId }); tickSubId = null; }
  fetchPanels();
  derivSend({ ticks: sym, subscribe: 1 });
}
function fetchPanels() {
  if (!currentSym || !ws || ws.readyState !== 1) return;
  panelsOf(mode).forEach(p => {
    const rid = derivSend({ ticks_history: currentSym, count: 200, granularity: p.tf, style: "candles", end: "latest" });
    pendingTf[rid] = p.tf;
  });
}
function onCandles(m) {
  const tf = m.req_id != null ? pendingTf[m.req_id] : null;
  if (!tf) return;
  delete pendingTf[m.req_id];
  barsByTf[tf] = (m.candles || []).map(c => ({
    epoch: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close
  }));
  const ready = panelsOf(mode).every(p => (barsByTf[p.tf] || []).length);
  if (ready) derivStatus(`Live · ${MODE_PLAN[mode].name} (${tfSummary(mode)})`);
  drawChart();
}
function updateBar(q, epoch) {
  panelsOf(mode).forEach(p => {
    const arr = barsByTf[p.tf];
    if (!arr || !arr.length) return;
    const bucket = Math.floor(epoch / p.tf) * p.tf;
    const last = arr[arr.length - 1];
    if (bucket === last.epoch) {
      last.close = q;
      last.high = Math.max(last.high, q);
      last.low = Math.min(last.low, q);
    } else if (bucket > last.epoch) {
      // a new candle starts at the previous close: its low must come from that
      // close, not from the previous candle's low (which can be far below it)
      arr.push({ epoch: bucket, open: last.close, high: Math.max(last.close, q), low: Math.min(last.close, q), close: q });
      if (arr.length > 200) arr.shift();
    }
  });
}
function onTick(tick, subscription) {
  if (subscription && subscription.id) tickSubId = subscription.id;
  if (currentSym && tick.symbol && tick.symbol !== currentSym) return;
  const q = +tick.quote;
  const epoch = +tick.epoch;
  const m1Bars = barsByTf[60] || [];
  const priorM1Bucket = m1Bars.length ? m1Bars[m1Bars.length - 1].epoch : null;
  const currentM1Bucket = Math.floor(epoch / 60) * 60;
  const newM1Candle = priorM1Bucket != null && currentM1Bucket > priorM1Bucket;
  prevQuote = lastTick ? lastTick.quote : null;
  if (openPrice === null) openPrice = q;
  lastTick = { quote: q, epoch };
  inferDecimals(tick.quote);
  updateBar(q, epoch);
  updateHero();
  drawChart();
  updateProps();
  // no auto-check on a new M1 candle — the readiness panel is refreshed instead
  if (newM1Candle || !lastGatePaint || Date.now() - lastGatePaint > 2000) renderGatePanel();
}
function updateHero() {
  if (!lastTick) return;
  const el = $("lastPrice");
  el.textContent = fmtPrice(lastTick.quote);
  const up = prevQuote === null || lastTick.quote >= prevQuote;
  el.className = "ph-price " + (up ? "up" : "down");
  $("tickTime").textContent = new Date(lastTick.epoch * 1000).toISOString().slice(11, 19) + " UTC";
  const d = $("tickDir");
  d.textContent = prevQuote === null ? "—" : (up ? "▲ Up" : "▼ Down");
  d.className = "ph-dir " + (up ? "up" : "down");
  const chg = openPrice ? (lastTick.quote - openPrice) / openPrice * 100 : 0;
  $("tickChange").textContent = (chg >= 0 ? "+" : "") + chg.toFixed(2) + "%";
}
/* ================= live readiness panel =================
   Everything a check would test, computed continuously with NO model call, so
   the trader can see a genuine alignment the moment it happens and then spend
   one manual check on it.                                     */
function gateToneOf(verdict) {
  return verdict === "LONG" ? "up" : verdict === "SHORT" ? "down" : "flat";
}
function renderGatePanel() {
  const box = $("gateRows");
  if (!box) return;
  lastGatePaint = Date.now();
  if (mode !== "scalping") {
    box.innerHTML = `<div class="gate-row"><span class="gate-k">${esc(MODE_PLAN[mode].name)}</span><span class="gate-v">Readiness checks are built for Scalping only.</span></div>`;
    return;
  }
  const slope = htfSlope();
  const gate = scalpingGate(closedBarsFor(300), closedBarsFor(60), slope);
  const row = (k, v, tone, sub) =>
    `<div class="gate-row"><span class="gate-k">${esc(k)}</span><span class="gate-v ${tone || ""}">${esc(v)}</span>`
    + (sub ? `<span class="gate-sub">${esc(sub)}</span>` : "") + `</div>`;
  const slopeTone = slope.D === "up" ? "up" : slope.D === "down" ? "down" : "flat";
  const toneOf = al => al === "aligned" ? (slope.D === "up" ? "up" : "down") : al === "against" ? (slope.D === "up" ? "down" : "up") : "flat";
  const toneTxt = al => al === "aligned" ? "with the slope" : al === "against" ? "AGAINST the slope" : "noise band";
  const steps = d => d.available ? `${d.countUp} up / ${d.countDown} down of ${d.of} closes` : "no closed candles yet";
  const atrTxt = d => d.available ? `${fmtSigned(d.netAtr)} ATR` : "—";
  box.innerHTML = [
    row("HTF slope · " + TF_LABEL[slope.tf], slope.label + "  (" + fmtSigned(slope.netAtr) + " ATR over 20 bars)", slopeTone),
    row("HTF displacement · " + TF_LABEL[300], gate.htf.available ? `${toneTxt(gate.htfAl)} · ${atrTxt(gate.htf)}` : "unavailable", toneOf(gate.htfAl), steps(gate.htf)),
    row("LTF displacement · " + TF_LABEL[60], gate.ltf.available ? `${toneTxt(gate.ltfAl)} · ${atrTxt(gate.ltf)}` : "unavailable", toneOf(gate.ltfAl), steps(gate.ltf)),
    row("Gate", gate.verdict === "NO TRADE" ? "NO GO" : "GO — " + gate.verdict, gateToneOf(gate.verdict), gate.reason)
  ].join("");
  const preview = $("signalPreviewCall");
  if (preview) preview.textContent = gate.verdict === "NO TRADE" ? "WAITING" : gate.verdict + " SETUP READY";
}

