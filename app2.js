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
  return list.filter(isForexPair);
}
function groupOf(s) { return isForexPair(s) ? "Forex" : ""; }
function buildMarketSelect() {
  const sel = $("inst");
  if (!sel) return;
  const pairs = activeSymbols.filter(isForexPair).sort((a, b) => String(a.display_name || a.symbol).localeCompare(String(b.display_name || b.symbol)));
  sel.innerHTML = "";
  if (!pairs.length) {
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "No forex pairs available";
    empty.disabled = true;
    empty.selected = true;
    sel.appendChild(empty);
    derivStatus("No forex pairs returned by the feed");
    return;
  }
  const og = document.createElement("optgroup");
  og.label = `Forex pairs (${pairs.length})`;
  pairs.slice(0, 120).forEach(s => {
    const o = document.createElement("option");
    o.value = s.symbol;
    o.textContent = (s.display_name || s.symbol) + " (" + s.symbol + ")";
    og.appendChild(o);
  });
  sel.appendChild(og);
  const prev = currentSym;
  const defaultPair = pairs.find(s => /frxEURUSD/i.test(s.symbol || "") || /EUR\s*\/\s*USD/i.test(s.display_name || "")) || pairs[0];
  const pick = pairs.some(s => s.symbol === prev) ? prev : defaultPair.symbol;
  if (pick) { sel.value = pick; subscribeInstrument(pick); }
}
function subscribeInstrument(sym) {
  if (!sym) return;
  const selected = activeSymbols.find(s => s.symbol === sym) || sym;
  if (!isForexPair(selected)) { toast("Only forex pairs are available in this version."); return; }
  currentSym = sym;
  currentProps = activeSymbols.find(s => s.symbol === sym) || null;
  if (currentProps) inferDecimals(currentProps.last_price || 0);
  lastTick = null; prevQuote = null; openPrice = null;
  barsByTf = {}; pendingTf = {};
  lastAutoM1Bucket = null;
  queuedAutoCheck = false;
  updateSignalPreview("WAITING", "The model will assess each new M1 candle.");
  setAutoStatus("Waiting for the next closed M1 candle.");
  updateProps(); drawChart();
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
  if (newM1Candle) requestAutoCheck(currentM1Bucket);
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
function updateProps() {
  const p = currentProps;
  const cls = classifyInstrument(p ? p.display_name : currentSym, p);
  const rows = [
    ["Symbol", currentSym || "—"],
    ["Display name", (p && p.display_name) || "—"],
    ["Market", [p && p.market, p && p.submarket].filter(Boolean).join(" / ") || "—"],
    ["Class", cls],
    ["Tradable", p && p.is_tradable !== undefined ? (p.is_tradable ? "Yes" : "No") : "—"],
    ["Last price", lastTick ? fmtPrice(lastTick.quote) : "—"]
  ];
  $("props").innerHTML = rows.map(([l, v]) => `<div><span class="l">${esc(l)}</span><span class="v">${esc(v)}</span></div>`).join("");
  $("phSym").textContent = currentSym || "—";
  $("phName").textContent = (p && p.display_name) || "—";
  const nice = cls === "forex" ? "Forex pair" : "Not a forex pair";
  $("classChip").textContent = nice;
  $("stClass").textContent = cls === "forex" ? "Forex only" : "Unavailable";
  const fd = $("footDisc");
  if (fd) fd.textContent = CLASS_DISCLAIMER[cls] || CLASS_DISCLAIMER.unknown;
  const symInput = $("symbol");
  if (symInput) symInput.value = (p && p.display_name) || currentSym || "";
  const plan = $("panelPlan");
  if (plan) plan.textContent = tfSummary(mode);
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
    if (m.active_symbols) { activeSymbols = normalizeActiveSymbols(m.active_symbols); buildMarketSelect(); return; }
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
      activeSymbols = normalizeActiveSymbols(m.active_symbols || []);
      buildMarketSelect();
    } catch (e) { derivStatus("Live prices unavailable", "relay: " + e.message); }
  })();
}
async function relayCandles() {
  if (!currentSym) return;
  for (const p of panelsOf(mode)) {
    try {
      const m = await relayFetch({ ticks_history: currentSym, count: 200, granularity: p.tf, style: "candles", end: "latest" });
      barsByTf[p.tf] = (m.candles || []).map(c => ({ epoch: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close }));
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
  lines.push(`Instrument class: ${cls === "forex" ? "spot forex" : cls}`);
  if (currentProps) {
    const det = [currentProps.market, currentProps.submarket].filter(Boolean).join(", ");
    if (det) lines.push(`Instrument detail (broker feed): market ${det}`);
    if (cls === "forex" && currentProps.is_tradable !== undefined)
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
  if (!data.available) return `${label} last-three-closed-bar displacement: unavailable.`;
  const aligned = direction === "up" || direction === "down"
    ? data.direction === direction ? "aligned" : "not aligned"
    : "no directional slope";
  const net = (data.net > 0 ? "+" : "") + fmtPrice(data.net);
  return `${label} last three CLOSED bars, oldest close ${fmtPrice(data.from)} to newest close ${fmtPrice(data.to)}: net ${net} (${data.direction}; ${aligned} with M5 slope).`;
}
function buildScalpingUserText(automatic = false) {
  const name = (currentProps && currentProps.display_name) || currentSym || "not specified";
  const slope = htfSlope();
  const m5 = computeThreeBarDisplacement(closedBarsFor(300));
  const m1 = computeThreeBarDisplacement(closedBarsFor(60));
  const live = lastTick ? fmtPrice(lastTick.quote) : "unavailable";
  const status = currentProps && currentProps.is_tradable === false ? "closed" : "open or not supplied";
  const rawM1 = barsByTf[60] || [];
  const formingM1 = rawM1.length > 1 ? rawM1[rawM1.length - 1] : null;
  const closedM1 = closedBarsFor(60);
  const spread = currentProps && Number(currentProps.spread) || 0;
  const guard = closedM1.length > 1 && (slope.D === "up" || slope.D === "down")
    ? knifeGuardAt(closedM1, formingM1, computeTR(closedM1), closedM1.length - 1, slope.D, spread, true)
    : { active: false, reasons: [], provisional: false };
  window.__lastScalpMetrics = { slope, m5, m1, guard };
  window.__lastStruct = { trend: slope, guard, plan: { htf: 300 } };
  const lines = [
    `Setup: Forex Scalping (${tfSummary("scalping")})`,
    `Forex pair: ${name} (${currentSym || "symbol unavailable"})`,
    `Broker market status: ${status}`,
    `Live price at check: ${live}`,
    automatic ? "Check timing: automatic request at the start of a new M1 candle; the AI response may arrive after its opening tick." : "Check timing: manual request; a valid signal is for the next M1 candle open.",
    `M5 slope from closed M5 bars: ${slope.label} (normalized displacement ${Number(slope.netAtr || 0).toFixed(2)} ATR).`,
    formatDisplacement(300, m5, slope.D),
    formatDisplacement(60, m1, slope.D),
    `Knife-guard warning (non-binding context): ${guard.active ? guard.reasons.join(", ") + (guard.provisional ? " (forming-bar warning)" : "") : "none"}.`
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
      ? `✅ <span><b>Everything's ready</b> — automatic forex checks run on each new M1 candle while this page is open.</span>`
      : `⚠️ <span>Automatic checks need an AI key. Add one in Settings.</span>`;
  } catch (_) {
    $("dotServer").className = "dot warn";
    $("stServer").textContent = "No key";
  }
}
function setAutoStatus(message) {
  const el = $("autoStatus");
  if (el) el.textContent = message;
}
function requestAutoCheck(bucket) {
  if (mode !== "scalping" || !currentSym || !Number.isFinite(bucket) || bucket <= 0) return;
  if (bucket === lastAutoM1Bucket) return;
  lastAutoM1Bucket = bucket;
  if (analysisInFlight) {
    queuedAutoCheck = true;
    setAutoStatus("New M1 candle detected; the latest check is queued.");
    return;
  }
  void analyze(true, { automatic: true });
}
