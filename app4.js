function fmtSwingBlock(tf, rows) {
  const label = TF_LABEL[tf] || String(tf);
  if (rows.length < 5) return ['### ' + label + ' - too few bars to tag moves.'];
  const res = tagSwings(rows, SWING_FLOOR);
  const a = res.atr;
  const all = res.pivots;
  const P = trimToStrongest(all, SWING_LIST_MAX);
  const p = function (v) { return Number(v).toFixed(decimals); };
  const tm = function (e) { return new Date(e * 1000).toISOString().slice(5, 16).replace('T', ' '); };
  const out = [];
  out.push('### ' + label + ' - turning points and displacement');
  out.push('A turn is listed only if the move into it travelled at least ' + SWING_FLOOR +
    ' x the normal ' + label + ' bar range, which is ' + (a ? p(a) : 'n/a') + ' over these ' +
    rows.length + ' bars. Smaller wiggles are not listed. Every price is the bar\'s actual wick.');
  if (!all.length) {
    out.push('No move cleared the threshold - this timeframe is too flat to have structure.');
    return out;
  }
  if (P.length < all.length) {
    out.push('This window produced ' + all.length + ' qualifying turns; the ' + P.length +
      ' most significant are listed below and the rest were dropped for length.');
  }
  out.push('turning point | wick price | bar time | move into it | vs normal bar');
  for (let i = 0; i < P.length; i++) {
    const q = P[i], prev = P[i - 1];
    const amp = prev ? Math.abs(q.price - prev.price) : null;
    const xr = (amp !== null && a) ? (amp / a).toFixed(1) + 'x' : '-';
    out.push((q.type === 'H' ? 'high' : 'low') + ' | ' + p(q.price) + ' | ' + tm(rows[q.i].epoch) +
      ' | ' + (amp !== null ? p(amp) : '-') + ' | ' + xr);
  }
  /* Displacement is the DIRECTION authority and lives on H1 ONLY.
     Shorter timeframes keep their turning-point tables for timing, but they
     never carry a direction read - nothing below H1 may set or reverse it. */
  if (tf !== 3600) return out;
  const H = P.filter(function (q) { return q.type === 'H'; }).map(function (q) { return q.price; });
  const L = P.filter(function (q) { return q.type === 'L'; }).map(function (q) { return q.price; });
  const netBars = a ? (rows[rows.length - 1].close - rows[0].close) / a : 0;
  let mech = 'NO LADDER', direction = 'NONE';
  if (H.length >= 2 && L.length >= 2 && a) {
    const sh = (H[H.length - 1] - H[H.length - 2]) / a;
    const sl = (L[L.length - 1] - L[L.length - 2]) / a;
    out.push('--- H1 DISPLACEMENT (this alone sets direction) ---');
    out.push('High step: ' + p(H[H.length - 2]) + ' -> ' + p(H[H.length - 1]) + ' (' +
      (sh >= 0 ? '+' : '') + sh.toFixed(1) + ' normal bars). Low step: ' + p(L[L.length - 2]) + ' -> ' +
      p(L[L.length - 1]) + ' (' + (sl >= 0 ? '+' : '') + sl.toFixed(1) + ' normal bars).');
    if (sh >= DISP_STEP && sl >= DISP_STEP) mech = 'PROGRESSIVE UP';
    else if (sh <= -DISP_STEP && sl <= -DISP_STEP) mech = 'PROGRESSIVE DOWN';
    else if (Math.abs(sh) < DISP_STEP && Math.abs(sl) < DISP_STEP) mech = 'STALLING';
    else mech = 'MIXED';
    out.push('Displacement read: ' + mech + '.');
  } else {
    out.push('--- H1 DISPLACEMENT (this alone sets direction) ---');
    out.push('The H1 window did not produce a high ladder and a low ladder to compare.');
  }
  if (mech === 'PROGRESSIVE UP') direction = 'UP';
  else if (mech === 'PROGRESSIVE DOWN') direction = 'DOWN';
  else {
    out.push('Fallback, because the ladder alone is not decisive: over these ' + rows.length +
      ' H1 bars price closed ' + (netBars >= 0 ? '+' : '') + netBars.toFixed(1) + ' normal bars net.');
    if (netBars >= 1.0) direction = 'UP (lean)';
    else if (netBars <= -1.0) direction = 'DOWN (lean)';
    else direction = 'NONE';
  }
  out.push('H1 DIRECTION: ' + direction + '.');
  if (direction === 'NONE') {
    out.push('With no H1 direction there is no trade in either direction.');
  } else if (direction.indexOf('lean') >= 0) {
    out.push('A lean is a real but weaker direction: you may trade with it, at reduced confidence.');
  } else {
    out.push('A clean displacement read is the strongest direction this system produces.');
  }
  out.push('Direction is H1 and nothing else. M5 and M1 may only time an entry inside it or refuse it - they can never set it, soften it or reverse it.');
  return out;
}

function buildOhlcContext() {
  const lines = [];
  lines.push("## RAW OHLC — the only market data you are given");
  lines.push("Closed bars only; the forming bar is excluded on purpose. The app does not decide trend, direction, levels or whether this is a range - that is all yours. But it does tag where the real moves ended, so you never have to guess a pivot price. Copy those prices exactly.");
  fetchTfs().forEach(tf => {
    const rows = ohlcRows(tf, OHLC_BARS[tf] || 40);
    lines.push("");
    lines.push(...fmtOhlcBlock(tf, rows));
    lines.push("");
    lines.push(...fmtSwingBlock(tf, rows));
  });
  return lines.join("\n");
}
function buildScalpingUserText(automatic = false) {
  const name = (currentProps && currentProps.display_name) || currentSym || "not specified";
  const live = lastTick ? fmtPrice(lastTick.quote) : "unavailable";
  const status = currentProps && currentProps.is_tradable === false ? "closed" : "open or not supplied";
  const scalpCls = classifyInstrument(name, currentProps);
  const h1Count = ohlcRows(3600, OHLC_BARS[3600] || 24).length;
  const lines = [
    `Setup: Real-market Scalping — timeframes M5 + M1, with ${h1Count} H1 bars for context`,
    `Instrument: ${name} (${currentSym || "symbol unavailable"}) — ${classLabelText(scalpCls)}`,
    `Quote precision: ${decimals} decimals (all prices you print must use it)`,
    `Broker market status: ${status}`,
    `Live price at check: ${live}`,
    "Check timing: manual request (auto-checks are off). A valid signal is for the next M1 candle open.",
    "Nothing is pre-computed. No trend, no slope, no pivots, no swing points, no ATR, no levels, no range verdict. The bars below are the entire input; all analysis is yours."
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
  // Hard block: a closed or suspended market never reaches the model.
  if (mode === "scalping" && !marketIsOpen(currentProps)) {
    const st = marketOpenState(currentProps);
    if (automatic) setAutoStatus(st.reason);
    else toast(st.reason);
    renderAccessBlock();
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
  const usr = "## TRADER CONTEXT\n" + buildUserText(automatic) + "\n\n" + buildOhlcContext();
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
function historyCardHtml() {
  // the entry recorded moments ago is the report being shown right now; older reads belong here
  const rows = historyFor(currentSym, mode, 5).filter(e => Date.now() - e.ts > 10000).slice(0, 4);
  if (!rows.length) return "";
  const body = rows.map(e => {
    const t = new Date(e.ts);
    const when = t.toISOString().slice(0, 10) + " " + t.toISOString().slice(11, 16) + " UTC";
    const call = e.verdict === "LONG" ? '<b class="up">LONG</b>'
      : e.verdict === "SHORT" ? '<b class="down">SHORT</b>' : "<b>NO TRADE</b>";
    const plan = e.verdict === "NO TRADE"
      ? esc((e.note || "no trade").slice(0, 90))
      : "entry " + esc(e.entry) + " · stop " + esc(e.stop) + " · TP1 " + esc(e.tp1);
    return `<tr><td>${esc(when)}</td><td>${call}</td><td>${plan}</td><td>${esc(histOutcome(e) || "—")}</td></tr>`;
  }).join("");
  return `<div id="histCard"><h3 style="font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin:16px 0 8px">Your past reads here</h3>
    <table class="levels"><tr><th>When</th><th>Call</th><th>Plan</th><th>Since</th></tr>${body}</table>
    <div class="hint" id="histFoot" style="margin-top:8px">Kept in this browser only, and sent with this analysis as context.
      <a href="#" id="forgetHist" style="color:#4c8dff;text-decoration:none">Forget this instrument</a></div></div>`;
}
function updateSignalPreview(verdict, reason, bracket, referencePrice) {
  const call = $("signalPreviewCall");
  const note = $("signalPreviewReason");
  const band = $("signalPreviewBracket");
  if (call) {
    call.textContent = verdict;
    call.className = "signal-preview-call " + (verdict === "LONG" ? "long" : verdict === "SHORT" ? "short" : "no-trade");
  }
  if (note) note.textContent = reason || "No confluence feedback returned.";
  if (band) {
    if ((verdict === "LONG" || verdict === "SHORT") && bracket) {
      const quote = referencePrice != null && Number.isFinite(Number(referencePrice))
        ? ` · Quote at check ${fmtPrice(referencePrice)}` : "";
      band.textContent = `Entry bracket: ${fmtPrice(bracket.low)}–${fmtPrice(bracket.high)}${quote}`;
      band.classList.add("show");
    } else {
      band.textContent = "";
      band.classList.remove("show");
    }
  }
}
