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
  $("phName").textContent = (p && p.display_name) || "—";
  const meta = classMeta(cls);
  $("classChip").textContent = meta ? meta.chip : "Unknown";
  $("stClass").textContent = "Real markets";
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
    `${label} last ${DISPLACEMENT_BARS} CLOSED bars, oldest close ${fmtPrice(data.from)} to newest close ${fmtPrice(data.to)}: net ${net} = ${fmtSigned(data.netAtr)} ATR, direction ${displacementDirectionLabel(data)}, ${aligned} with the M5 slope.`,
    `${label} closes oldest to newest: ${closes} (${data.countUp} up, ${data.countDown} down, ${data.of} steps).`,
    `A reading between -${DISPLACEMENT_ATR_MIN} and +${DISPLACEMENT_ATR_MIN} ATR is inside the noise band and does NOT count as against the slope.`
  ].join(" ");
}
function buildScalpingUserText(automatic = false) {
  const name = (currentProps && currentProps.display_name) || currentSym || "not specified";
  const slope = htfSlope();
  // Five closed bars on BOTH timeframes, normalised by each timeframe's own ATR.
  const gate = scalpingGate(closedBarsFor(300), closedBarsFor(60), slope);
  const m5 = gate.htf;
  const m1 = gate.ltf;
  const live = lastTick ? fmtPrice(lastTick.quote) : "unavailable";
  const status = currentProps && currentProps.is_tradable === false ? "closed" : "open or not supplied";
  const rawM1 = barsByTf[60] || [];
  const formingM1 = rawM1.length > 1 ? rawM1[rawM1.length - 1] : null;
  const closedM1 = closedBarsFor(60);
  const spread = currentProps && Number(currentProps.spread) || 0;
  const guard = closedM1.length > 1 && (slope.D === "up" || slope.D === "down")
    ? knifeGuardAt(closedM1, formingM1, computeTR(closedM1), closedM1.length - 1, slope.D, spread, true)
    : { active: false, reasons: [], provisional: false };
  window.__lastScalpMetrics = { slope, m5, m1, guard, gate };
  window.__lastStruct = { trend: slope, guard, plan: { htf: 300 } };
  const scalpCls = classifyInstrument(name, currentProps);
  const lines = [
    `Setup: Real-market Scalping (${tfSummary("scalping")})`,
    `Instrument: ${name} (${currentSym || "symbol unavailable"}) — ${classLabelText(scalpCls)}`,
    `Quote precision: ${decimals} decimals (all prices you print must use it)`,
    `Broker market status: ${status}`,
    `Live price at check: ${live}`,
    "Check timing: manual request (auto-checks are off). A valid signal is for the next M1 candle open.",
    `M5 slope from closed M5 bars: ${slope.label} (normalized displacement ${Number(slope.netAtr || 0).toFixed(2)} ATR).`,
    `App gate pre-check (slope is supreme): ${gate.verdict} — ${gate.reason}`,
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
async function analyze(fresh, options = {}) {
  const automatic = !!options.automatic;
  if (analysisInFlight) {
    if (automatic) queuedAutoCheck = true;
    else toast("A check is already running");
    return;
  }
  const requestMode = mode;
  const requestSymbol = currentSym;
  const p = $("provider").value;
  const isCustom = p === "custom";
  const panels = panelsOf(requestMode);
  if (panels.some(pp => !(barsByTf[pp.tf] || []).length)) {
    if (automatic) setAutoStatus("Waiting for live M5 and M1 candles to load.");
    else toast("Still loading candles…");
    return;
  }
  const localKey = $("apiKey").value.trim();
  const model = isCustom ? ($("customModel").value.trim() || "default")
    : ($("model").value.trim() || DEFAULT_MODEL[p]);
  const hasKey = isCustom ? !!$("customUrl").value.trim()
    : p === "openrouter" ? !!(serverKeys.openrouter || localKey) : !!(serverKeys.gemini || localKey);
  if (!hasKey) {
    if (automatic) setAutoStatus("Add an AI key in Settings to enable automatic checks.");
    else toast("Analysis isn't set up yet — add your key in Settings");
    return;
  }

  analysisInFlight = true;
  if (automatic) {
    setAutoStatus("Checking the new M1 candle with the AI… the response may arrive after its open.");
  } else {
    showTab("report");
    $("result").innerHTML = `<div class="placeholder"><div class="spinner"></div>Reviewing the ${esc(tfSummary(requestMode))} ${esc((classMeta(classifyInstrument(currentProps ? currentProps.display_name : requestSymbol, currentProps)) || {}).label || "market")} setup…</div>`;
  }
  if ($("go")) $("go").disabled = true;
  const shot = buildComposite();
  const referencePrice = lastTick && Number.isFinite(Number(lastTick.quote)) ? Number(lastTick.quote) : null;
  const cache = loadCache();
  const fp = fingerprint(shot.b64);
  if (requestMode !== "scalping" && !automatic && !fresh && cache[fp] && Date.now() - cache[fp].ts < 30 * 60 * 1000) {
    renderReport(cache[fp].obj, { reused: true, ts: cache[fp].ts });
    toast("Reused the read from a few minutes ago");
    analysisInFlight = false;
    if ($("go")) $("go").disabled = false;
    return;
  }
  const asOf = lastTick && lastTick.epoch
    ? new Date(lastTick.epoch * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC"
    : "unknown time";
  const sys = buildSystemPrompt(requestMode, requestSymbol, asOf);
  const usr = "## TRADER CONTEXT\n" + buildUserText(automatic);
  const full = sys + "\n\n" + usr;

  const once = async () => {
    if (isCustom) return callCustom(sys, usr);
    if (serverKeys[p]) {
      const r = await fetch("/api/analyze", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: full, image: { b64: shot.b64, mime: shot.mime }, model, provider: p, symbolCode: requestSymbol || "", mode: requestMode })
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
    if (currentSym !== requestSymbol || mode !== requestMode) {
      if (automatic) setAutoStatus("Discarded a late response for the previous pair.");
      return;
    }
    if (obj) {
      if (requestMode !== "scalping") pushHistory(obj, lastTick ? lastTick.quote : null);
      renderReport(obj, { automatic, referencePrice });
      if (requestMode !== "scalping") {
        cache[fp] = { ts: Date.now(), obj };
        saveCache(cache);
      }
      $("navBadgeReport").classList.add("show");
    } else {
      console.warn("unparsed model output:", text);
      if (automatic) setAutoStatus("The AI reply could not be read; the next M1 check will retry.");
      else $("result").innerHTML = `<div class="err">The AI's reply couldn't be read — please try again.</div>`;
    }
  } catch (e) {
    console.error(e);
    const msg = String(e.message || e);
    let help = "Something went wrong while analyzing. Please try again.";
    if (/402|credit/i.test(msg)) help = "This model is out of credit — switch to another model in Settings.";
    else if (/403|spend limit/i.test(msg)) help = "This model is blocked by a spend limit — switch models in Settings.";
    else if (/API key|401/i.test(msg)) help = "The AI key isn't working. Check it in Settings → Advanced.";
    else if (/429|quota|rate/i.test(msg)) help = "It's busy right now — wait a minute and try again.";
    else if (/503|502|500|overloaded/i.test(msg)) help = "The AI is overloaded right now — wait a minute and try again.";
    else if (/fetch/i.test(msg)) help = "Couldn't reach the AI service. Check your connection and try again.";
    if (automatic) setAutoStatus("Automatic check failed: " + help);
    else $("result").innerHTML = `<div class="err">❌ ${esc(help)}</div>`;
  } finally {
    analysisInFlight = false;
    if ($("go")) $("go").disabled = false;
    // no auto-queue to drain: manual checks run one at a time by design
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
async function callCustom(system, userText) {
  let base = $("customUrl").value.trim().replace(/\/+$/, "");
  if (!base) throw new Error("Model address missing");
  const url = /\/chat\/completions$/.test(base) ? base : /\/v1$/.test(base) ? base + "/chat/completions" : base + "/v1/chat/completions";
  const key = $("customKey").value.trim();
  const shot = buildComposite();
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { "Authorization": "Bearer " + key } : {}) },
    body: JSON.stringify({
      model: $("customModel").value.trim() || "default", temperature: 0.1,
      messages: [
        { role: "system", content: system },
        { role: "user", content: [{ type: "text", text: userText }, { type: "image_url", image_url: { url: shot.dataUrl } }] }
      ]
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error && (data.error.message || JSON.stringify(data.error))) || ("HTTP " + res.status));
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw new Error("The model returned nothing");
  return text;
}
function extractJson(text) {
  let t = String(text || "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a === -1 || b === -1) return null;
  try { return JSON.parse(t.slice(a, b + 1).replace(/,\s*([}\]])/g, "$1")); } catch (_) { return null; }
}

/* ================= report ================= */
