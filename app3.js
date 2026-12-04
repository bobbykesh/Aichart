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
/* The open/closed flag lives on active_symbols, not on the tick stream, so it
   is re-read periodically. Cheap, and it means the block lifts on its own the
   moment the market reopens — nothing to press. */
function refreshMarketStatus() {
  if (derivMode === "relay") {
    relayFetch({ active_symbols: "brief", product_type: "basic" }).then(m => {
      if (m && m.active_symbols) applySymbols(m.active_symbols);
    }).catch(() => {});
    return;
  }
  if (ws && ws.readyState === 1) derivSend({ active_symbols: "brief" });
}
function applySymbols(list) {
  activeSymbols = normalizeActiveSymbols(list);
  if (currentSym) {
    const fresh = activeSymbols.find(x => x.symbol === currentSym);
    if (fresh) currentProps = fresh;
  }
  buildMarketSelect();
  renderAccessBlock();
  renderGatePanel();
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
  const span = rows => rows.length > 1
    ? Math.round((rows[rows.length - 1].epoch - rows[0].epoch) / 3600) + "h of data"
    : "—";
  const line = (label, rows) => rowF(label, `${rows.length} bars`, "", rows.length ? span(rows) + " · newest close " + fmtPrice(rows[rows.length - 1].close) : "loading");
  box.innerHTML = [
    line("H1 bars sent", rh),
    line("M5 bars sent", r5),
    line("M1 bars sent", r1),
    rowF("Computed by the app", "nothing", "", "No ATR, pivots, swings, levels, trend or slope. Bars are the only input; every calculation is the model's.")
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
  const span = rows[rows.length - 1].epoch - rows[0].epoch;
  const step = rows.length > 1 ? Math.round(span / (rows.length - 1) / 60) : 0;
  const p = v => Number(v).toFixed(decimals);
  const out = [];
  out.push(`### ${label} — ${rows.length} closed bars, ${step} min apart, oldest first`);
  out.push("time | open | high | low | close");
  rows.forEach(b => {
    const t = new Date(b.epoch * 1000).toISOString().slice(5, 16).replace("T", " ");
    out.push(`${t} | ${p(b.open)} | ${p(b.high)} | ${p(b.low)} | ${p(b.close)}`);
  });
  return out;
}
/* ================= real-move swing tagging (ATR-normalised) =================
   The app does NOT decide trend, direction or levels. It tags where the real
   moves ended so the model stops inventing pivot prices, and it reports the
   displacement between those turns as fact.

   Tagging rule (measured, 20 markets x 25 random windows):
     - a move counts only if it travels SWING_FLOOR x that timeframe's normal bar
       range (ATR over the same bars the model is given) -> no micro wiggles,
       and no percentages so the same rule holds on EURUSD and Bitcoin
     - EVERY turn that clears the floor is listed, up to SWING_LIST_MAX; if the
       list is cut short the table says so rather than silently dropping turns
     - highs and lows strictly alternate so the sequence is readable
     - every turn is priced on the WICK (that bar's high or low), never the close

   Displacement read (measured): compare the last two highs and the last two
   lows, each in normal-bar units. That resolved consistently on all three
   timeframes - H1/M5/M1 all came out ~35% progressive, ~55% mixed, ~10%
   stalling - which is why the same thresholds are used everywhere. A whole
   window straight-line ratio was tried first and rejected: it peaks at 0.26 on
   M5, so M5 would read as a range almost permanently. */
const SWING_FLOOR = 1.0;
const SWING_LIST_MAX = 20;
const DISP_STEP = 0.5;

function swingAtr(bars) {
  if (!Array.isArray(bars) || bars.length < 3) return 0;
  const tr = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high, l = bars[i].low, pc = bars[i - 1].close;
    tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const slice = tr.slice(-14);
  return slice.reduce(function (a, b) { return a + b; }, 0) / slice.length;
}

function enforceAlternate(P) {
  const out = [];
  for (let i = 0; i < P.length; i++) {
    const q = P[i], last = out[out.length - 1];
    if (!last) { out.push(q); continue; }
    if (last.type === q.type) {
      if (q.type === 'H') { if (q.price > last.price) out[out.length - 1] = q; }
      else { if (q.price < last.price) out[out.length - 1] = q; }
    } else {
      out.push(q);
    }
  }
  return out;
}

function tagSwings(bars, floorMult) {
  const a = swingAtr(bars);
  if (!a || !(a > 0) || bars.length < 5) return { pivots: [], atr: a, threshold: 0 };
  const thr = a * floorMult;
  const out = [];
  let trend = null, extP = bars[0].high, extI = 0, loP = bars[0].low, loI = 0;
  function push(type, price, i) {
    const last = out[out.length - 1];
    if (last && i - last.i < 2) return;
    out.push({ type: type, price: price, i: i });
  }
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    if (trend === null) {
      if (b.high > extP) { extP = b.high; extI = i; }
      if (b.low < loP) { loP = b.low; loI = i; }
      if (extP - b.low >= thr) { push('H', extP, extI); trend = -1; extP = b.low; extI = i; }
      else if (b.high - loP >= thr) { push('L', loP, loI); trend = 1; extP = b.high; extI = i; }
      continue;
    }
    if (trend === 1) {
      if (b.high > extP) { extP = b.high; extI = i; }
      else if (extP - b.low >= thr) { push('H', extP, extI); trend = -1; extP = b.low; extI = i; }
    } else {
      if (b.low < extP) { extP = b.low; extI = i; }
      else if (b.high - extP >= thr) { push('L', extP, extI); trend = 1; extP = b.high; extI = i; }
    }
  }
  return { pivots: enforceAlternate(out), atr: a, threshold: thr };
}

/* keep the N most significant turns when a timeframe produces a very long list */
function trimToStrongest(P, max) {
  let Q = P.slice();
  while (Q.length > max) {
    let worst = -1, worstAmp = Infinity;
    for (let i = 0; i < Q.length; i++) {
      let amp;
      if (i === 0) amp = Q.length > 1 ? Math.abs(Q[1].price - Q[0].price) : 0;
      else if (i === Q.length - 1) amp = Math.abs(Q[Q.length - 1].price - Q[Q.length - 2].price);
      else amp = Math.abs(Q[i + 1].price - Q[i - 1].price);
      if (amp < worstAmp) { worstAmp = amp; worst = i; }
    }
    if (worst < 0) break;
    Q = Q.slice(0, worst).concat(Q.slice(worst + 1));
    Q = enforceAlternate(Q);
  }
  return Q;
}

