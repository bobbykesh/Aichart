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
  if (!Array.isArray(list)) return list;
  list.forEach(s => {
    if (!s.symbol && s.underlying_symbol) {
      s.symbol = s.underlying_symbol;
      s.display_name = s.underlying_symbol_name || s.underlying_symbol;
      s.market = s.market || s.underlying_symbol_type;
      s.is_tradable = s.exchange_is_open === 1 && !s.is_trading_suspended;
    }
  });
  return list;
}
function groupOf(s) {
  const m = String(s.market || "").toLowerCase(), sub = String(s.submarket || "").toLowerCase();
  if (m.includes("synthetic")) return "Synthetics";
  if (m.includes("forex")) return "Forex";
  if (sub.includes("metal")) return "Metals";
  if (m.includes("commodit")) return "Commodities";
  if (m.includes("crypto")) return "Crypto";
  if (m.indexOf("indices") === 0 || m.includes("index")) return "Indices";
  if (m.includes("stock")) return "Stocks";
  return "Other";
}
function buildMarketSelect() {
  const sel = $("inst");
  if (!sel || !activeSymbols.length) return;
  const prev = currentSym;
  const buckets = {};
  activeSymbols.forEach(s => { const k = groupOf(s); (buckets[k] = buckets[k] || []).push(s); });
  sel.innerHTML = "";
  ["Synthetics", "Forex", "Metals", "Indices", "Commodities", "Crypto", "Stocks", "Other"].forEach(k => {
    const arr = (buckets[k] || []).sort((a, b) => String(a.display_name || a.symbol).localeCompare(String(b.display_name || b.symbol)));
    if (!arr.length) return;
    const og = document.createElement("optgroup");
    og.label = `${k} (${arr.length})`;
    arr.slice(0, 120).forEach(s => {
      const o = document.createElement("option");
      o.value = s.symbol;
      o.textContent = (s.display_name || s.symbol) + " (" + s.symbol + ")";
      og.appendChild(o);
    });
    sel.appendChild(og);
  });
  let pick = prev;
  if (!pick || !activeSymbols.some(s => s.symbol === pick)) {
    const syn = activeSymbols.filter(s => groupOf(s) === "Synthetics");
    const vol = syn.find(s => /^R_100$/.test(s.symbol)) || syn.find(s => /volatility 100/i.test(s.display_name || "")) || syn[0];
    pick = (vol || activeSymbols[0] || {}).symbol;
  }
  if (pick) { sel.value = pick; subscribeInstrument(pick); }
}
function subscribeInstrument(sym) {
  if (!sym) return;
  currentSym = sym;
  currentProps = activeSymbols.find(s => s.symbol === sym) || null;
  if (currentProps) inferDecimals(currentProps.last_price || 0);
  lastTick = null; prevQuote = null; openPrice = null;
  barsByTf = {}; pendingTf = {};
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
  prevQuote = lastTick ? lastTick.quote : null;
  if (openPrice === null) openPrice = q;
  lastTick = { quote: q, epoch: +tick.epoch };
  inferDecimals(tick.quote);
  updateBar(q, +tick.epoch);
  updateHero();
  drawChart();
  updateProps();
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
  const nice = cls === "synthetic" ? "Synthetic" : "Real market · " + cls;
  $("classChip").textContent = nice;
  $("stClass").textContent = cls === "synthetic" ? "Synthetic" : "Real market";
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
function buildUserText() {
  const name = (currentProps && currentProps.display_name) || currentSym || "not specified";
  const cls = classifyInstrument(name, currentProps);
  const panels = panelsOf(mode);
  const lines = [];
  lines.push(`Mode: ${MODE_PLAN[mode].name} (${panels.map(p => panelLabel(p)).join(" | ")})`);
  lines.push(`Symbol/market: ${name}`);
  lines.push(`Instrument class: ${cls}${cls === "synthetic" ? "" : " (real market)"}`);
  if (currentProps) {
    const det = [currentProps.market, currentProps.submarket].filter(Boolean).join(", ");
    if (det) lines.push(`Instrument detail (broker feed): market ${det}`);
    if (cls !== "synthetic" && currentProps.is_tradable !== undefined)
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
      ? `✅ <span><b>Everything's ready</b> — pick a setup mode and tap <b>Analyze</b>.</span>`
      : `⚠️ <span>Analysis isn't set up — the AI key is missing on the server.</span>`;
  } catch (_) {
    $("dotServer").className = "dot warn";
    $("stServer").textContent = "No key";
  }
}
async function analyze(fresh) {
  const p = $("provider").value;
  const isCustom = p === "custom";
  const panels = panelsOf(mode);
  if (panels.some(pp => !(barsByTf[pp.tf] || []).length)) { toast("Still loading candles…"); return; }
  const localKey = $("apiKey").value.trim();
  const model = isCustom ? ($("customModel").value.trim() || "default")
    : ($("model").value.trim() || DEFAULT_MODEL[p]);
  const hasKey = isCustom ? !!$("customUrl").value.trim()
    : p === "openrouter" ? !!(serverKeys.openrouter || localKey) : !!(serverKeys.gemini || localKey);
  if (!hasKey) { toast("Analysis isn't set up yet — add your key in Settings"); return; }

  showTab("report");
  const shot = buildComposite();
  const cache = loadCache();
  const fp = fingerprint(shot.b64);
  if (!fresh && cache[fp] && Date.now() - cache[fp].ts < 30 * 60 * 1000) {
    renderReport(cache[fp].obj, { reused: true, ts: cache[fp].ts });
    toast("Reused the read from a few minutes ago");
    return;
  }
  const asOf = lastTick && lastTick.epoch
    ? new Date(lastTick.epoch * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC"
    : "unknown time";
  const sys = buildSystemPrompt(mode, currentSym, asOf);
  const usr = "## TRADER CONTEXT\n" + buildUserText();
  const full = sys + "\n\n" + usr;

  $("result").innerHTML = `<div class="placeholder"><div class="spinner"></div>Reading ${panels.length} panels (${esc(tfSummary(mode))})…<br><span style="font-size:12.5px">${esc(MODE_PLAN[mode].name)} mode — HTF decides, LTF times</span></div>`;
  $("go").disabled = true;

  const once = async () => {
    if (isCustom) return callCustom(sys, usr);
    if (serverKeys[p]) {
      const r = await fetch("/api/analyze", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: full, image: { b64: shot.b64, mime: shot.mime }, model, provider: p, symbolCode: currentSym || "" })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || ("HTTP " + r.status));
      return d.text;
    }
    return p === "gemini" ? callGemini(localKey, model, full, shot) : callOpenRouter(localKey, model, sys, usr, shot);
  };
  const ask = async () => {
    try { return await once(); }
    catch (e) {
      const msg = String(e.message || e);
      const busy = /overloaded|429|503|502|500|exhausted|quota|rate|busy|unavailable|try again later/i.test(msg);
      const permanent = /API key|401|402|403|404|400|not found|not valid|credits|spend/i.test(msg);
      if (busy && !permanent) { await new Promise(r => setTimeout(r, 3000)); return once(); }
      throw e;
    }
  };
  try {
    let text = await ask();
    let obj = extractJson(text);
    if (!obj) {
      text = await ask();
      obj = extractJson(text);
    }
    if (obj) {
      pushHistory(obj, lastTick ? lastTick.quote : null);
      renderReport(obj, null);
      cache[fp] = { ts: Date.now(), obj };
      saveCache(cache);
      $("navBadgeReport").classList.add("show");
    } else {
      console.warn("unparsed model output:", text);
      $("result").innerHTML = `<div class="err">The AI's reply couldn't be read — please try again.</div>`;
    }
  } catch (e) {
    console.error(e);
    const msg = String(e.message || e);
    let help = "Something went wrong while analyzing. Please try again.";
    if (/402|credit/i.test(msg)) help = "This model is out of credit — switch to a free model in Settings.";
    else if (/403|spend limit/i.test(msg)) help = "This model is blocked by a spend limit — switch models in Settings.";
    else if (/API key|401/i.test(msg)) help = "The AI key isn't working. Check it in Settings → Advanced.";
    else if (/429|quota|rate/i.test(msg)) help = "It's busy right now — wait a minute and try again.";
    else if (/503|502|500|overloaded/i.test(msg)) help = "The AI is overloaded right now — wait a minute and try again.";
    else if (/fetch/i.test(msg)) help = "Couldn't reach the AI service. Check your connection and try again.";
    $("result").innerHTML = `<div class="err">❌ ${esc(help)}</div>`;
  } finally {
    $("go").disabled = false;
  }
}
async function callGemini(key, model, prompt, shot) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const mk = cfg => ({
    contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: shot.mime, data: shot.b64 } }] }],
    ...(cfg ? { generationConfig: cfg } : {})
  });
  const post = cfg => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(mk(cfg)) });
  let res = await post({ temperature: 0.1, maxOutputTokens: 4096, responseMimeType: "application/json" });
  if (res.status === 400) res = await post({ temperature: 0.1, maxOutputTokens: 4096 });
  if (res.status === 400) res = await post(null);
  const data = await res.json();
  if (!res.ok) throw new Error((data.error && data.error.message) || ("HTTP " + res.status));
  const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  const text = parts.map(x => x.text || "").join("");
  if (!text) throw new Error("Empty response");
  return text;
}
async function callOpenRouter(key, model, system, userText, shot) {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
    body: JSON.stringify({
      model, temperature: 0.1,
      messages: [
        { role: "system", content: system },
        { role: "user", content: [{ type: "text", text: userText }, { type: "image_url", image_url: { url: shot.dataUrl } }] }
      ]
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error((data.error && (data.error.message || JSON.stringify(data.error))) || ("HTTP " + res.status));
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw new Error("Empty response");
  return text;
}
