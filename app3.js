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
  updateProps(); drawChart(); renderGatePanel(); renderAccessBlock();
  if (derivMode === "relay") { relayCandles(); relayPollTick(); return; }
  if (!ws || ws.readyState !== 1) { derivStatus("Connecting live prices…"); return; }
  if (tickSubId) { derivSend({ forget: tickSubId }); tickSubId = null; }
  fetchPanels();
  derivSend({ ticks: sym, subscribe: 1 });
}
function fetchPanels() {
  if (!currentSym || !ws || ws.readyState !== 1) return;
  fetchTfs().forEach(tf => {
    const rid = derivSend({ ticks_history: currentSym, count: 200, granularity: tf, style: "candles", end: "latest" });
    pendingTf[rid] = tf;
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
/* ================= access block =================
   Blocks analysis only. The market can always be selected and its chart always
   watched — only the model call is withheld while the broker says it is shut. */
function renderAccessBlock() {
  const box = $("accessBlock");
  const btn = $("go");
  const hint = $("analyzeHint");
  if (!box) return;
  const st = marketOpenState(currentProps);
  const blocked = !st.known || !st.open || st.suspended;
  box.hidden = !blocked;
  if (blocked) {
    $("accessTitle").textContent = st.suspended ? "Market suspended" : (st.known ? "Market closed" : "Market status unknown");
    $("accessMsg").textContent = blocked && st.known && !st.open && !st.suspended
      ? st.reason + " The chart and live prices stay available; analysis unlocks by itself when the market reopens."
      : st.reason;
  }
  if (btn) {
    btn.disabled = blocked;
    btn.title = blocked ? "Analysis is unavailable while this market is closed." : "";
  }
  if (hint) hint.hidden = blocked;
  // the readiness panel must not advertise GO on a market that cannot be traded
  if (blocked) {
    const call = $("signalPreviewCall");
    if (call) call.textContent = "BLOCKED";
    const rows = $("gateRows");
    if (rows) rows.innerHTML = `<div class="gate-row"><span class="gate-k">Access</span><span class="gate-v flat">BLOCKED</span><span class="gate-sub">${esc(st.reason)}</span></div>`;
  }
}
function renderGatePanel() {
  const box = $("gateRows");
  if (!box) return;
  lastGatePaint = Date.now();
  if (mode !== "scalping") {
    box.innerHTML = `<div class="gate-row"><span class="gate-k">${esc(MODE_PLAN[mode].name)}</span><span class="gate-v">Evidence panel is built for Scalping only.</span></div>`;
    return;
  }
  if (!marketIsOpen(currentProps)) { renderAccessBlock(); return; }
  /* EVIDENCE ONLY. The app no longer decides trend, so this panel reports facts
     the model will also receive: volatility, range edges, bar counts. It never
     says GO or NO GO — that judgement belongs to the model now. */
  const rowF = (k, v, tone, sub) =>
    `<div class="gate-row"><span class="gate-k">${esc(k)}</span><span class="gate-v ${tone || ""}">${esc(v)}</span>`
    + (sub ? `<span class="gate-sub">${esc(sub)}</span>` : "") + `</div>`;
  const rowsFor = (tf, limit) => ohlcRows(tf, limit);
  const r5 = rowsFor(300, OHLC_BARS[300]), r1 = rowsFor(60, OHLC_BARS[60]), rh = rowsFor(3600, OHLC_BARS[3600]);
  const edge = rows => rows.length
    ? `${fmtPrice(Math.min(...rows.map(b => b.low)))} – ${fmtPrice(Math.max(...rows.map(b => b.high)))}`
    : "—";
  const lastClose = rows => rows.length ? fmtPrice(rows[rows.length - 1].close) : "—";
  const posIn = rows => {
    if (!rows.length) return "—";
    const hi = Math.max(...rows.map(b => b.high)), lo = Math.min(...rows.map(b => b.low));
    const c = rows[rows.length - 1].close;
    return hi > lo ? Math.round((c - lo) / (hi - lo) * 100) + "% of range" : "—";
  };
  box.innerHTML = [
    rowF("Volatility ATR(14)", `M5 ${fmtPrice(atrOf(r5))}`, "", `M1 ${fmtPrice(atrOf(r1))} · H1 ${fmtPrice(atrOf(rh))}`),
    rowF("H1 range (" + rh.length + " bars)", edge(rh), "", "last close " + lastClose(rh) + " · " + posIn(rh)),
    rowF("M5 range (" + r5.length + " bars)", edge(r5), "", "last close " + lastClose(r5) + " · " + posIn(r5)),
    rowF("M1 range (" + r1.length + " bars)", edge(r1), "", "last close " + lastClose(r1) + " · " + posIn(r1)),
    rowF("Analysis", "model decides", "", "The app supplies bars only — no trend, slope or momentum verdict is computed.")
  ].join("");
  const preview = $("signalPreviewCall");
  if (preview && /SETUP READY/.test(preview.textContent || "")) preview.textContent = "WAITING";
  return;
}

function updateProps() {
  const p = currentProps;
  const cls = classifyInstrument(p ? p.display_name : currentSym, p);
  const rows = [
    ["Symbol", currentSym || "—"],
    ["Display name", (p && p.display_name) || "—"],
    ["Market", [p && p.market, p && p.submarket].filter(Boolean).join(" / ") || "—"],
    ["Class", (classMeta(cls) || {}).label || cls],
    ["Tradable", p && p.is_tradable !== undefined ? (p.is_tradable ? "Yes" : "No") : "—"],
    ["Last price", lastTick ? fmtPrice(lastTick.quote) : "—"]
  ];
  $("props").innerHTML = rows.map(([l, v]) => `<div><span class="l">${esc(l)}</span><span class="v">${esc(v)}</span></div>`).join("");
  $("phSym").textContent = currentSym || "—";
  const openState = marketOpenState(p);
  const tickTimeEl = $("tickTime");
  if (tickTimeEl) tickTimeEl.title = openState.known && !openState.open ? "Market closed — quote is the last traded price." : "";
  $("phName").textContent = (p && p.display_name) || "—";
  const meta = classMeta(cls);
  $("classChip").textContent = meta ? meta.chip : "Unknown";
  $("stClass").textContent = "Real markets";
  const fd = $("footDisc");
  if (fd) fd.textContent = CLASS_DISCLAIMER[cls] || CLASS_DISCLAIMER.unknown;
  const symInput = $("symbol");
  if (symInput) symInput.value = (p && p.display_name) || currentSym || "";
  const plan = $("panelPlan");
  if (plan) plan.textContent = tfSummary(mode) + " · direction " + TF_LABEL[SLOPE_TF];
}

/* ================= sockets ================= */
function connectDeriv() {
  if (derivMode === "relay") return;
  if (keepAlive) { clearInterval(keepAlive); keepAlive = null; }
  const url = DERIV_ENDPOINTS[wsEndpoint % DERIV_ENDPOINTS.length];
  try { ws = new WebSocket(url); } catch (e) { scheduleReconnect(); return; }
  derivStatus("Connecting live prices…", url);
  ws.onopen = () => {
    reconnectDelay = 1500; wsFails = 0;
    setChip(false);
    $("stDeriv").textContent = "Connected";
    derivStatus("Live prices updating");
    derivSend({ active_symbols: "brief" });
    keepAlive = setInterval(() => { if (ws && ws.readyState === 1) derivSend({ ping: 1 }); }, 25000);
    if (currentSym) subscribeInstrument(currentSym);
  };
  ws.onmessage = ev => {
    if (ev.data === "ping") { try { ws.send("pong"); } catch (_) {} return; }
    let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
    if (m.active_symbols) { applySymbols(m.active_symbols); return; }
    if (m.candles) { onCandles(m); return; }
    if (m.tick) { onTick(m.tick, m.subscription); return; }
    if (m.error) { derivStatus("Couldn't load that market", "Deriv: " + (m.error.message || "")); }
  };
  ws.onclose = e => {
    if (keepAlive) { clearInterval(keepAlive); keepAlive = null; }
    wsFails++;
    if (wsFails % 2 === 0) wsEndpoint++;
    if (e && e.code === 1006) ws1006++; else ws1006 = 0;
    if ((ws1006 >= 2 || wsFails >= 4) && derivMode === "ws") { startRelay(); return; }
    setChip(true); $("stDeriv").textContent = "Reconnecting";
    scheduleReconnect();
  };
  ws.onerror = () => derivStatus("Live prices unavailable", "socket error");
}
function scheduleReconnect() {
  setTimeout(connectDeriv, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 1.6, 10000);
}
async function relayFetch(payload) {
  const r = await fetch("/api/deriv?payload=" + encodeURIComponent(JSON.stringify(payload)));
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.ok) throw new Error(d.error || ("HTTP " + r.status));
  return d.data;
}
function startRelay() {
  if (derivMode === "relay") return;
  derivMode = "relay";
  try { if (ws) { ws.onclose = null; ws.onmessage = null; ws.close(); } } catch (_) {}
  derivStatus("Using backup connection…");
  (async () => {
    try {
      const m = await relayFetch({ active_symbols: "brief", product_type: "basic" });
      applySymbols(m.active_symbols || []);
      buildMarketSelect();
    } catch (e) { derivStatus("Live prices unavailable", "relay: " + e.message); }
  })();
}
async function relayCandles() {
  if (!currentSym) return;
  for (const tf of fetchTfs()) {
    try {
      const m = await relayFetch({ ticks_history: currentSym, count: 200, granularity: tf, style: "candles", end: "latest" });
      barsByTf[tf] = (m.candles || []).map(c => ({ epoch: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close }));
      drawChart();
    } catch (e) { derivStatus("Live prices unavailable", "relay candles: " + e.message); }
  }
}
async function relayPollTick() {
  if (relayPoll) clearInterval(relayPoll);
  const pull = async () => {
    if (!currentSym) return;
    try {
      const m = await relayFetch({ ticks_history: currentSym, count: 1, end: "latest", style: "ticks" });
      const pr = m.history && m.history.prices, tm = m.history && m.history.times;
      if (!pr || !pr.length) return;
      onTick({ quote: pr[pr.length - 1], epoch: +(tm && tm[tm.length - 1]) }, null);
    } catch (_) {}
  };
  relayPoll = setInterval(pull, 2000);
  pull();
}

/* ================= user text for the model ================= */
function buildPriorReads() {
  const rows = historyFor(currentSym, mode, 5);
  if (!rows.length) return "";
  const live = lastTick ? fmtPrice(lastTick.quote) : null;
  const out = [];
  out.push("");
  out.push("## YOUR PRIOR READS ON THIS INSTRUMENT");
  out.push("Your own earlier calls on this same instrument in this same mode, kept by the browser. Oldest at the bottom.");
  out.push("Treat them as context, never as commitments:");
  out.push("- If the market has invalidated one of these, say so plainly and change your mind. Do not defend an old call.");
  out.push("- Do not carry over a level, a bias or a stop that the current panels no longer support.");
  out.push("- If nothing material has changed, repeating the same call is correct. Say the setup is unchanged.");
  if (live) out.push("- Any entry price listed below is historical. The live price is " + live + ", and your entry.price must be that number.");
  rows.forEach(e => {
    const when = new Date(e.ts).toISOString().slice(0, 16).replace("T", " ") + " UTC";
    const head = when + " | " + e.verdict + (e.conviction ? " (" + e.conviction + " conviction)" : "");
    const body = e.verdict === "NO TRADE"
      ? "no trade" + (e.note ? ": " + e.note : "")
      : "entry " + e.entry + " stop " + e.stop + " TP1 " + e.tp1 + (e.rr ? ", R:R " + e.rr : "") + (e.note ? " - " + e.note : "");
    const oc = histOutcome(e);
    out.push("- " + head + " | " + body + (oc ? " | since: " + oc : ""));
  });
  return out.join("\n");
}
function buildLegacyUserText() {
  const name = (currentProps && currentProps.display_name) || currentSym || "not specified";
  const cls = classifyInstrument(name, currentProps);
  const panels = panelsOf(mode);
  const lines = [];
  lines.push(`Mode: ${MODE_PLAN[mode].name} (${panels.map(p => panelLabel(p)).join(" | ")})`);
  lines.push(`Symbol/market: ${name}`);
  lines.push(`Instrument class: ${classLabelText(cls)}`);
  if (currentProps && currentProps.pip_size) lines.push(`Quote precision: ${decimals} decimals (broker pip size ${currentProps.pip_size})`);
  if (currentProps) {
    const det = [currentProps.market, currentProps.submarket].filter(Boolean).join(", ");
    if (det) lines.push(`Instrument detail (broker feed): market ${det}`);
    if (currentProps.is_tradable !== undefined)
      lines.push(`Market status: ${currentProps.is_tradable ? "open" : "closed"}`);
  }
  if (lastTick) lines.push(`Live price: ${fmtPrice(lastTick.quote)} at ${new Date(lastTick.epoch * 1000).toISOString()} (for MARKET, entry.price must be this number; for BUY_LIMIT/SELL_LIMIT, use the resting level)`);
  const ltf = panels[panels.length - 1];
  const arr = barsByTf[ltf.tf] || [];
  if (arr.length) {
    const bucket = lastTick ? Math.floor(lastTick.epoch / ltf.tf) * ltf.tf : null;
    lines.push(`Last candle on ${TF_LABEL[ltf.tf]}: ${bucket === arr[arr.length - 1].epoch ? "open" : "closed"}`);
  }
  const notes = $("notes") && $("notes").value.trim();
  if (notes) lines.push(`Trader notes: ${notes}`);
  // The app-computed slope trend is the only direction the model is given, so
  // the STRUCTURE block is attached for every prompt version.
  if (typeof analyzeStructure === "function" && barsByTf) {
    const live = lastTick && lastTick.quote != null ? Number(lastTick.quote) : null;
    const sp = (currentProps && Number(currentProps.spread)) || 0;
    const st = analyzeStructure(barsByTf, mode, live, sp, true);
    window.__lastStruct = st;
    if (st && st.structureText) lines.push("", st.structureText);
    if (st && st.fiveBarText) lines.push("", st.fiveBarText);
  }
  return lines.join("\n") + buildPriorReads();
}

function closedBarsFor(tf) {
  const raw = barsByTf[tf] || [];
  // The final live bar is still forming. Only closed candles may confirm displacement.
  return raw.length > 1 ? raw.slice(0, -1) : [];
}
function formatDisplacement(tf, data, direction) {
  const label = TF_LABEL[tf] || String(tf);
  if (!data || !data.available) return `${label} last-${DISPLACEMENT_BARS}-closed-bar displacement: unavailable (needs ${DISPLACEMENT_BARS} closed bars).`;
  const aligned = displacementAlignment(data, direction);
  const net = (data.net > 0 ? "+" : "") + fmtPrice(data.net);
  const closes = data.closes.map(c => fmtPrice(c)).join(" -> ");
  return [
    `${label} last ${DISPLACEMENT_BARS} CLOSED bars, oldest close ${fmtPrice(data.from)} to newest close ${fmtPrice(data.to)}: net ${net} = ${fmtSigned(data.netAtr)} ATR, direction ${displacementDirectionLabel(data)}, ${aligned} with the H1 direction.`,
    `${label} closes oldest to newest: ${closes} (${data.countUp} up, ${data.countDown} down, ${data.of} steps).`,
    `A reading between -${DISPLACEMENT_ATR_MIN} and +${DISPLACEMENT_ATR_MIN} ATR is inside the noise band and does NOT count as against the slope.`
  ].join(" ");
}
/* ================= raw OHLC for the model =================
   The app no longer decides trend. It supplies the evidence — closed bars and
   pre-computed turning points — and the model makes the call. Everything here
   is a fact: timestamps, prices, ATR, range edges. No slope, no R², no state. */
function ohlcRows(tf, limit) {
  const raw = barsByTf[tf] || [];
  if (raw.length < 2) return [];
  const closed = raw.slice(0, -1);                       // never the forming bar
  const bars = closed.slice(-limit);
  return bars.map(b => ({ epoch: +b.epoch, open: +b.open, high: +b.high, low: +b.low, close: +b.close }));
}
function fmtOhlcBlock(tf, rows) {
  const label = TF_LABEL[tf] || String(tf);
  if (!rows.length) return [label + ": no closed bars available."];
  const atr = atrOf(rows);
  let hi = -Infinity, lo = Infinity;
  rows.forEach(b => { if (b.high > hi) hi = b.high; if (b.low < lo) lo = b.low; });
  const span = rows[rows.length - 1].epoch - rows[0].epoch;
  const step = rows.length > 1 ? Math.round(span / (rows.length - 1) / 60) : 0;
  const p = v => Number(v).toFixed(decimals);
  const out = [];
  out.push(`### ${label} — last ${rows.length} CLOSED bars (${step} min apart), oldest first`);
  out.push(`range: high ${p(hi)} / low ${p(lo)} / ATR(14) ${p(atr)}   (${(rows.length - 1)} close-to-close steps)`);
  out.push("time | open | high | low | close");
  rows.forEach((b, idx) => {
    const t = new Date(b.epoch * 1000).toISOString().slice(5, 16).replace("T", " ");
    out.push(`${t} | ${p(b.open)} | ${p(b.high)} | ${p(b.low)} | ${p(b.close)}`);
  });
  const piv = rawPivots(rows.map((b, i) => ({ ...b, i })), 2);
  if (piv.length) {
    const hh = piv.filter(x => x.type === 'H').slice(-5).map(x => p(x.price));
    const ll = piv.filter(x => x.type === 'L').slice(-5).map(x => p(x.price));
    out.push(`turning points, oldest first — highs: ${hh.length ? hh.join(", ") : "none"}`);
    out.push(`turning points, oldest first — lows : ${ll.length ? ll.join(", ") : "none"}`);
  }
  return out;
}
function buildOhlcContext() {
  const lines = [];
  lines.push("## RAW OHLC — evidence for your own analysis");
  lines.push("These are closed bars only; the forming bar is excluded on purpose. Compute your own structure, swings and levels from them. Nothing below is a judgement — it is data.");
  fetchTfs().forEach(tf => {
    const rows = ohlcRows(tf, OHLC_BARS[tf] || 40);
    lines.push("");
    lines.push(...fmtOhlcBlock(tf, rows));
  });
  return lines.join("\n");
}
function buildScalpingUserText(automatic = false) {
  const name = (currentProps && currentProps.display_name) || currentSym || "not specified";
  const live = lastTick ? fmtPrice(lastTick.quote) : "unavailable";
  const status = currentProps && currentProps.is_tradable === false ? "closed" : "open or not supplied";
  const atr5 = atrOf(ohlcRows(300, 40));
  const atr1 = atrOf(ohlcRows(60, 40));
  const atrH1 = atrOf(ohlcRows(3600, 24));
  const p = v => (v > 0 ? "+" : "") + Number(v).toFixed(decimals);
  const scalpCls = classifyInstrument(name, currentProps);
  const lines = [
    `Setup: Real-market Scalping (${tfSummary("scalping")}, direction read from H1)`,
    `Instrument: ${name} (${currentSym || "symbol unavailable"}) — ${classLabelText(scalpCls)}`,
    `Quote precision: ${decimals} decimals (all prices you print must use it)`,
    `Broker market status: ${status}`,
    `Live price at check: ${live}`,
    "Check timing: manual request (auto-checks are off). A valid signal is for the next M1 candle open.",
    `Volatility for scale: ATR(14) — M5 ${p(atr5)}, M1 ${p(atr1)}, H1 ${p(atrH1)}. Use these to judge whether a move is large or small; do not read them as a direction.`,
    "The app supplies no trend, slope, momentum or range verdict. Read the bars below and decide for yourself."
  ];
  const notes = $("notes") && $("notes").value.trim();
  if (notes) lines.push(`Trader notes: ${notes}`);
  return lines.join("\n");
}
function buildUserText(automatic = false) {
  return mode === "scalping" ? buildScalpingUserText(automatic) : buildLegacyUserText();
}

/* ================= call the model ================= */
function loadCache() { try { return JSON.parse(localStorage.getItem("chartAgentCache_v3") || "{}"); } catch (_) { return {}; } }
function saveCache(c) {
  // keep only entries still inside the 30-minute TTL so the quota is never exhausted
  const now = Date.now(), out = {};
  Object.keys(c || {}).forEach(k => {
    const e = c[k];
    if (e && e.ts && now - e.ts < 30 * 60 * 1000) out[k] = e;
  });
  try { localStorage.setItem("chartAgentCache_v3", JSON.stringify(out)); } catch (_) {}
}

/* ================= memory: this browser's own past reads ================= */
const HIST_KEY = "chartAgentHistory_v1";
const HIST_PER_KEY = 8;                           // kept per instrument + mode
const HIST_TOTAL_MAX = 240;                       // overall cap
const HIST_MAX_AGE = 1000 * 60 * 60 * 24 * 30;    // 30 days
function readHistory() {
  try { const a = JSON.parse(localStorage.getItem(HIST_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}
function writeHistory(a) { try { localStorage.setItem(HIST_KEY, JSON.stringify(a)); } catch (_) {} }
function histKey(sym, m) { return String(sym || "") + "|" + String(m || ""); }
function historyFor(sym, m, limit) {
  const key = histKey(sym, m), now = Date.now();
  return readHistory()
    .filter(e => e && histKey(e.sym, e.mode) === key && now - e.ts < HIST_MAX_AGE)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, limit || HIST_PER_KEY);
}
function pushHistory(obj, price) {
  if (!obj || !currentSym) return;
  const v = String(obj.verdict || "NO TRADE").toUpperCase();
  const isTrade = v === "LONG" || v === "SHORT";
  const en = obj.entry || {}, rk = obj.risk || {}, tg = obj.targets || {}, nv = obj.not_viable || {};
  const rec = {
    ts: Date.now(),
    sym: currentSym,
    name: (currentProps && currentProps.display_name) || currentSym,
    mode: mode,
    verdict: isTrade ? v : "NO TRADE",
    conviction: String(obj.conviction || ""),
    entry: isTrade ? String(en.price || "") : "",
    stop: isTrade ? String(rk.stop || "") : "",
    tp1: isTrade ? String(tg.tp1 || "") : "",
    rr: isTrade ? String(tg.rr != null && tg.rr !== "" ? tg.rr : (tg.rr_tp1 != null ? tg.rr_tp1 : "")) : "",
    note: String(isTrade ? (obj.why || obj.thesis || "") : (nv.reason || "")).replace(/\s+/g, " ").slice(0, 160),
    price: typeof price === "number" ? price : null
  };
  const all = readHistory();
  const same = all.filter(e => histKey(e.sym, e.mode) === histKey(rec.sym, rec.mode)).sort((a, b) => b.ts - a.ts)[0];
  // pressing analyze twice on an unchanged read must not stack duplicates
  if (same && same.verdict === rec.verdict && same.entry === rec.entry && Date.now() - same.ts < 60000) return;
  all.push(rec);
  const kept = [], seen = {};
  all.sort((a, b) => b.ts - a.ts).forEach(e => {
    const k = histKey(e.sym, e.mode);
    seen[k] = (seen[k] || 0) + 1;
    if (seen[k] <= HIST_PER_KEY && Date.now() - e.ts < HIST_MAX_AGE && kept.length < HIST_TOTAL_MAX) kept.push(e);
  });
  writeHistory(kept);
}
// what the market has done to a past call since it was made
function histOutcome(e, now) {
  const p = typeof now === "number" ? now : (lastTick ? lastTick.quote : null);
  if (p === null) return "";
  if (e.verdict === "NO TRADE") return e.price ? "price was " + fmtPrice(e.price) + ", now " + fmtPrice(p) : "";
  const stop = parseFloat(e.stop), tp1 = parseFloat(e.tp1);
  if (e.verdict === "LONG") {
    if (!isNaN(tp1) && p >= tp1) return "TP1 reached";
    if (!isNaN(stop) && p <= stop) return "stopped out";
  } else {
    if (!isNaN(tp1) && p <= tp1) return "TP1 reached";
    if (!isNaN(stop) && p >= stop) return "stopped out";
  }
  return "still open";
}
function fingerprint(b64) {
  let h = 5381;
  const seed = mode + "|" + currentSym + "|";
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) | 0;
  for (let i = 0; i < b64.length; i += 997) h = ((h << 5) + h + b64.charCodeAt(i)) | 0;
  h = ((h << 5) + h + b64.length) | 0;
  return seed + (h >>> 0);
}
function fillModels() {
  const sel = $("model");
  const prev = sel.value;
  const opts = MODEL_OPTIONS[$("provider").value] || [];
  if (!opts.length) { sel.innerHTML = `<option value="">your own model (below)</option>`; sel.disabled = true; return; }
  sel.disabled = false;
  sel.innerHTML = opts.map(o => `<option value="${o.v}">${o.l}</option>`).join("");
  if (opts.some(o => o.v === prev)) sel.value = prev;
}
async function probeServer() {
  try {
    const r = await fetch("/api/analyze", { method: "GET" });
    if (!r.ok) throw new Error("no function");
    const d = await r.json();
    serverKeys = { gemini: !!(d.hasGemini || d.hasKey), openrouter: !!d.hasOpenRouter };
    const ok = serverKeys.gemini || serverKeys.openrouter;
    $("dotServer").className = "dot " + (ok ? "on" : "warn");
    $("stServer").textContent = ok ? "Ready" : "No key";
    $("modeMsg").innerHTML = ok
      ? `✅ <span><b>Everything's ready</b> — press Check now whenever you want a fresh signal.</span>`
      : `⚠️ <span>Checks need an AI key. Add one in Settings.</span>`;
  } catch (_) {
    $("dotServer").className = "dot warn";
    $("stServer").textContent = "No key";
  }
}
function setAutoStatus(message) {
  const el = $("autoStatus");
  if (el) el.textContent = message;
}
/* Automatic analysis is OFF.
   There is no per-M1-candle trigger: a check only happens when the trader
   presses "Check now". Slope, five-bar displacement and the knife-guard are
   still recomputed on every tick for the readiness panel, which calls no model
   and costs no quota. */
