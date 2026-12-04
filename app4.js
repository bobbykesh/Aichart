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
function renderScalpingSignalReport(obj, meta) {
  const R = $("result");
  if (!obj) { R.innerHTML = `<div class="err">No signal came back.</div>`; return; }
  if (obj.error) { R.innerHTML = `<div class="err">⚠️ ${esc(obj.error)}</div>`; return; }
  const raw = String(obj.verdict || obj.signal || "NO TRADE").trim().toUpperCase();
  let verdict = ["LONG", "SHORT", "NO TRADE"].includes(raw) ? raw : "NO TRADE";
  let reason = String(obj.reason || "No clear confluence feedback was returned.").replace(/\s+/g, " ").trim().slice(0, 240);
  let bracket = null;
  if (verdict === "LONG" || verdict === "SHORT") {
    const candidate = obj.entry_bracket;
    const low = candidate && typeof candidate === "object" && !Array.isArray(candidate) ? Number(candidate.low) : NaN;
    const high = candidate && typeof candidate === "object" && !Array.isArray(candidate) ? Number(candidate.high) : NaN;
    if (Number.isFinite(low) && Number.isFinite(high) && low > 0 && high > low) {
      bracket = { low, high };
    } else {
      verdict = "NO TRADE";
      reason = "No valid entry bracket was returned, so no signal is shown.";
    }
  }
  const referencePrice = meta && meta.referencePrice != null && Number.isFinite(Number(meta.referencePrice))
    ? Number(meta.referencePrice) : null;
  const cls = verdict === "LONG" ? "v-long" : verdict === "SHORT" ? "v-short" : "v-none";
  updateSignalPreview(verdict, reason, bracket, referencePrice);
  const status = $("autoStatus");
  const checked = new Date().toISOString().slice(11, 19) + " UTC";
  if (status) status.textContent = `${meta && meta.automatic ? "Automatic check" : "Check"} complete · ${verdict} · ${checked}`;
  if (meta && meta.automatic && (verdict === "LONG" || verdict === "SHORT")) {
    const band = `${fmtPrice(bracket.low)}–${fmtPrice(bracket.high)}`;
    toast(`${verdict} signal: ${band} · ${currentProps && currentProps.display_name || currentSym || ""}`);
  }
  let html = "";
  if (meta && meta.reused) html += `<div class="reuse">Reused a recent result for this unchanged chart.</div>`;
  html += `<div class="verdict ${cls}"><div class="vmain"><div class="vtxt">${verdict}</div></div><div class="vmeta"><span class="vpill">${esc((currentProps && currentProps.display_name) || currentSym || "Market")}</span><span class="vpill">M5 + M1 · Scalping</span></div></div>`;
  if (bracket) {
    const quoteLine = referencePrice === null ? "" : `<div class="entry-bracket-reference">Quote at check: ${esc(fmtPrice(referencePrice))}</div>`;
    html += `<div class="entry-bracket-box ${verdict === "LONG" ? "long" : "short"}"><div class="entry-bracket-label">ENTRY BRACKET</div><div class="entry-bracket-range">${esc(fmtPrice(bracket.low))}–${esc(fmtPrice(bracket.high))}</div>${quoteLine}</div>`;
  }
  // the model's own structure read — this replaced the app's computed gate
  const tr = (obj.trend_read && typeof obj.trend_read === "object") ? obj.trend_read : null;
  if (tr) {
    const bits = [];
    if (tr.htf) bits.push(`<div class="model-read-row"><span class="mrk">Trend</span><span class="mrv">${esc(String(tr.htf).slice(0, 300))}</span></div>`);
    if (tr.break_level !== null && tr.break_level !== undefined && Number.isFinite(Number(tr.break_level)))
      bits.push(`<div class="model-read-row"><span class="mrk">Structure breaks at</span><span class="mrv">${esc(fmtPrice(Number(tr.break_level)))}</span></div>`);
    if (tr.summary) bits.push(`<div class="model-read-row"><span class="mrk">Read</span><span class="mrv">${esc(String(tr.summary).slice(0, 200))}</span></div>`);
    if (obj.structure_notes) bits.push(`<div class="model-read-row"><span class="mrk">Structure</span><span class="mrv">${esc(String(obj.structure_notes).slice(0, 300))}</span></div>`);
    if (obj.momentum) bits.push(`<div class="model-read-row"><span class="mrk">Momentum</span><span class="mrv">${esc(String(obj.momentum).slice(0, 300))}</span></div>`);
    if (obj.confidence) bits.push(`<div class="model-read-row"><span class="mrk">Confidence</span><span class="mrv">${esc(String(obj.confidence))}</span></div>`);
    html += `<div class="model-read"><div class="model-read-head">Model's structure read</div>${bits.join("")}</div>`;
  }
  html += `<div class="whyline"><b>Reason:</b> ${esc(reason)}</div>`;
  html += `<div class="hint" style="margin-top:12px">Entry bracket is a reference zone. Execution and risk management remain with the trader.</div>`;
  R.innerHTML = html;
}
function renderReport(obj, meta) {
  if (mode === "scalping") return renderScalpingSignalReport(obj, meta);
  return renderLegacyReport(obj, meta);
}
function renderLegacyReport(obj, meta) {
  const R = $("result");
  if (!obj) { R.innerHTML = `<div class="err">No report came back.</div>`; return; }
  if (obj.error) { R.innerHTML = `<div class="err">⚠️ ${esc(obj.error)}</div>`; return; }
  const v = String(obj.verdict || "NO TRADE").toUpperCase();
  const isTrade = v === "LONG" || v === "SHORT";
  // v1 replies carry instrument.class; v2 replies carry instrument_class.
  const instRaw = (obj.instrument && obj.instrument.class) || obj.instrument_class || "";
  const cls = classifyInstrument(instRaw || currentSym, currentProps);
  const instTxt = instRaw || cls;
  const tfs = obj.timeframes || {};
  const panels = panelsOf(mode);

  let html = "";
  if (meta && meta.reused) {
    const mins = Math.max(0, Math.round((Date.now() - meta.ts) / 60000));
    html += `<div class="reuse">💾 Same chart as ${mins < 1 ? "moments" : mins + " min"} ago — reused so it costs nothing.</div>`;
  }
  const vCls = v === "LONG" ? "v-long" : v === "SHORT" ? "v-short" : "v-none";
  const stPhase = (obj.setup && obj.setup.phase) || (window.__lastStruct && window.__lastStruct.phase) || "";
  const phaseChip = stPhase && stPhase !== "none" ? `<span class="vpill">${esc(stPhase.replace(/_/g, " ").toUpperCase())}</span>` : "";
  const appVeto = window.__lastStruct && window.__lastStruct.guard && window.__lastStruct.guard.active;
  const vetoedByApp = appVeto && isTrade;
  html += `<div class="verdict ${vCls}"><div class="vmain"><div class="vtxt">${esc(vetoedByApp ? "VETOED BY APP (" + v + ")" : (isTrade ? v : "NO TRADE"))}</div>${phaseChip}`
        + (obj.conviction ? `<span class="conv">${esc(obj.conviction)} conviction</span>` : "")
        + `</div><div class="vmeta">`
        + `<span class="vpill vmode">${esc(instTxt)} · ${esc(MODE_PLAN[mode].name)}</span>`
        + `<span class="vpill">${esc((currentProps && currentProps.display_name) || currentSym || "")} · ${esc(tfSummary(mode))}</span>`
        + `</div></div>`;

  // timeframe roles actually read
  if (tfs.htf || tfs.ltf || tfs.timing) {
    const rows = [];
    panels.forEach(p => {
      const key = p.role === "HTF" ? "htf" : p.role === "TIMING" ? "timing" : "ltf";
      const read = tfs[key];
      if (read) rows.push(`<tr><td>${esc(panelLabel(p))}</td><td>${esc(read)}</td></tr>`);
    });
    if (rows.length) html += `<div class="report-grid" style="grid-template-columns:1fr"><div><h3>Timeframe read</h3><table class="levels"><tr><th>Panel</th><th>What it says</th></tr>${rows.join("")}</table></div></div>`;
  }

  // trend (slope) — the single authoritative direction read
  const tr = (window.__lastStruct && window.__lastStruct.trend) || null;
  if (tr) {
    const tLabel = tr.label || (tr.D === "up" ? "UP" : tr.D === "down" ? "DOWN" : "FLAT");
    const tCls = tr.D === "up" ? "struct-up" : tr.D === "down" ? "struct-down" : "struct-range";
    const arrow = tr.D === "up" ? "▲" : tr.D === "down" ? "▼" : "▬";
    const net = tr.netAtr != null ? ` · ${Number(tr.netAtr) > 0 ? "+" : ""}${Number(tr.netAtr).toFixed(2)} ATR` : "";
    const _htfTf = (window.__lastStruct && window.__lastStruct.plan && window.__lastStruct.plan.htf);
    const htfName = _htfTf != null ? (TF_LABEL[_htfTf] || String(_htfTf)) : "";
    html += `<div class="swings-head"><h3>Trend (slope) — ${esc(htfName)}</h3><span class="struct-badge ${tCls}">${arrow} ${esc(tLabel)}</span></div>`;
    html += `<div class="hint" style="margin:0 0 6px">Regression slope = <b>${esc(tr.slope != null ? Number(tr.slope).toFixed(4) : "—")}</b>${esc(net)} · app-computed from closed bars, authoritative.</div>`;
  }

  // The v2 prompt returns rr_tp1 / horizon {estimate, unit} / thesis, so read
  // both shapes instead of printing blanks and "[object Object]".
  const fmtVal = x => (x == null || x === "" ? "—" : String(x));
  const fmtHorizon = h => {
    if (h == null || h === "") return "—";
    if (typeof h === "object") return (((h.estimate != null ? h.estimate : "") + " " + (h.unit || "")).trim()) || "—";
    return String(h);
  };
  if (isTrade) {
    const en = obj.entry || {}, rk = obj.risk || {}, tg = obj.targets || {};
    const rr = tg.rr != null && tg.rr !== "" ? tg.rr : tg.rr_tp1;
    const tk = (label, val, cls, span) => `<div class="tk${span ? " " + span : ""}"><div class="tl">${label}</div><div class="tv ${cls || ""}">${val}</div></div>`;
    html += `<div class="ticket">
      ${tk("Entry", `${esc(en.type || "MARKET")} ${esc(fmtVal(en.price))}`)}
      ${tk("Stop", esc(fmtVal(rk.stop)), "down")}
      ${tk("TP1", esc(fmtVal(tg.tp1)), "up")}
      ${tk("R : R", esc(fmtVal(rr)))}
      ${tk("Horizon", esc(fmtHorizon(obj.horizon)), "", "hz")}
      ${tk("Invalidation", esc(rk.invalidation || "—"), "small", "span3")}
    </div>`;
    const why = obj.why || obj.thesis;
    if (why) html += `<div class="whyline"><b>Why now:</b> ${esc(why)}</div>`;
    if (en.trigger_confirmed) html += `<div class="hint">Trigger: ${esc(en.trigger_confirmed)}</div>`;
    if (rk.stop_reason) html += `<div class="hint">Stop sits there because: ${esc(rk.stop_reason)}</div>`;
    if (rk.stop_distance != null && rk.stop_distance !== "") html += `<div class="hint">Stop distance: ${esc(rk.stop_distance)}</div>`;
    if (tg.runner) html += `<div class="hint">Runner: ${esc(tg.runner)}</div>`;
    if (tg.tp2 != null && tg.tp2 !== "") html += `<div class="hint">TP2: ${esc(tg.tp2)}${tg.rr_tp2 != null && tg.rr_tp2 !== "" ? ` (R:R ${esc(tg.rr_tp2)})` : ""}</div>`;
  } else {
    const nv = obj.not_viable || {};
    const watch = nv.what_would_make_it_viable || nv.would_flip_if;
    html += `<div class="noviable"><b>Not viable right now — no market entry worth taking.</b>
      <p>${esc(nv.reason || "No clean market entry at the current price.")}</p>
      ${watch ? `<p class="watch"><b>Watch for:</b> ${esc(watch)}</p>` : ""}</div>`;
  }

  // v1 replies describe the chart with context.* and levels[]; v2 replies use
  // setup.* and a single trigger object. Show whichever the model actually sent.
  const cx = obj.context || {};
  const setup = obj.setup || {};
  const appTrend = (window.__lastStruct && window.__lastStruct.trend) || null;
  const visStructure = cx.structure || (appTrend ? (appTrend.D === "up" ? "up" : appTrend.D === "down" ? "down" : "range") : "");
  const visCandle = cx.last_candle ? "last candle " + cx.last_candle : (setup.last_candle_read || "");
  const visSummary = cx.summary || "";
  const visMomentum = cx.momentum || (setup.momentum_read ? "Momentum: " + setup.momentum_read : "");
  const lv = (obj.levels || []).map(l =>
    `<tr><td>${esc(l.type || "")}</td><td>${esc(l.price || "")}</td><td>${esc(l.distance || "")}</td><td>${esc(l.note || "")}${l.tf ? ` <span style="color:var(--muted2)">·${esc(l.tf)}</span>` : ""}</td></tr>`
  ).join("");
  const trg = obj.trigger || null;
  const trigTable = trg ? `<table class="levels">
      <tr><th>Trigger</th><th>Price</th><th>Detail</th></tr>
      <tr><td>Level</td><td>${esc(fmtVal(trg.level))}</td><td>${esc([trg.direction, String(trg.type || "").replace(/_/g, " "), trg.panel].filter(Boolean).join(" · "))}</td></tr>
      ${trg.stop_beyond != null && trg.stop_beyond !== "" ? `<tr><td>Stop beyond</td><td>${esc(trg.stop_beyond)}</td><td></td></tr>` : ""}
      ${trg.cancel_if != null && trg.cancel_if !== "" ? `<tr><td>Cancel if</td><td>${esc(trg.cancel_if)}</td><td>close beyond</td></tr>` : ""}
      ${trg.rr_at_trigger != null && trg.rr_at_trigger !== "" ? `<tr><td>R:R at trigger</td><td>${esc(trg.rr_at_trigger)}</td><td></td></tr>` : ""}
      ${trg.expires_after != null && trg.expires_after !== "" ? `<tr><td>Expires after</td><td>${esc(trg.expires_after)}</td><td>closed ${esc(trg.panel || "")} bars</td></tr>` : ""}
      ${trg.condition ? `<tr><td>Condition</td><td colspan="2">${esc(trg.condition)}</td></tr>` : ""}
    </table>` : "";
  html += `<div class="report-grid">
    <div><h3>What is visible</h3>
      <div class="hint" style="margin:0 0 6px">Trend (slope): <b>${esc(visStructure || "—")}</b>${visCandle ? " · " + esc(visCandle) : ""}</div>
      ${visSummary ? `<p class="whyline">${esc(visSummary)}</p>` : ""}
      ${visMomentum ? `<p class="whyline">${esc(visMomentum)}</p>` : ""}
      ${setup.counter_candle_veto === true ? `<p class="whyline">Counter-candle veto: active</p>` : ""}
    </div>
    <div><h3>${lv ? "Key levels" : (trg ? "Trigger" : "Key levels")}</h3>
      ${lv ? `<table class="levels"><tr><th>Type</th><th>Price</th><th>From price</th><th>Note</th></tr>${lv}</table>` : (trigTable || `<div class="hint">No levels returned.</div>`)}
    </div>
  </div>`;

  if (obj.flip) html += `<div class="flip"><b>Would flip if:</b> ${esc(obj.flip)} <span style="color:#6b7385">— not a trade</span></div>`;
  const cav = (obj.caveats || []).filter(Boolean);
  if (cav.length) html += `<h3 style="font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin:14px 0 8px">Caveats</h3><ul class="cav">${cav.map(c => `<li>${esc(c)}</li>`).join("")}</ul>`;

  html += historyCardHtml();
  R.innerHTML = html + `<div class="hint" style="margin-top:14px;border-top:1px solid var(--border);padding-top:10px">${esc(obj.disclaimer || "Educational chart analysis only — not financial advice.")}</div>`;
  const fh = $("forgetHist");
  if (fh) fh.addEventListener("click", ev => {
    ev.preventDefault();
    const key = histKey(currentSym, mode);
    writeHistory(readHistory().filter(e => histKey(e.sym, e.mode) !== key));
    const card = $("histCard");
    if (card) card.innerHTML = '<div class="hint">History cleared for this instrument.</div>';
    toast("Forgot past reads for this instrument");
  });
}

/* ================= tabs / settings / events ================= */
function showTab(name) {
  document.querySelectorAll(".pane").forEach(p => p.classList.toggle("on", p.id === "pane-" + name));
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".mobile-tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  if (name === "chart") requestAnimationFrame(drawChart);
}
document.querySelectorAll(".nav-btn, .mobile-tabs button").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));
$("topSettingsBtn").addEventListener("click", () => showTab("settings"));

function setMode(m, fromUser) {
  if (!MODE_PLAN[m]) return;
  if (fromUser && m !== "scalping") return;
  mode = m;
  lastAutoM1Bucket = null;
  queuedAutoCheck = false;
  document.querySelectorAll("#modeSeg button").forEach(b => b.classList.toggle("on", b.dataset.mode === m));
  localStorage.setItem("chartAgentMode", m);
  updateProps();
  barsByTf = {}; pendingTf = {};
  drawChart();
  renderGatePanel();
  if (derivMode === "relay") relayCandles();
  else if (ws && ws.readyState === 1) fetchPanels();
  const mt = $("modeNameText");
  if (mt) mt.textContent = MODE_PLAN[m].name;
  const h = $("analyzeHint");
  if (h) h.innerHTML = m === "scalping"
    ? "Nothing is sent to the AI until you press Check now. The readiness panel above updates live and costs no quota."
    : `${esc(MODE_PLAN[m].name)} mode — ${esc(tfSummary(m))}. HTF decides, LTF times.`;
  if (fromUser) toast(MODE_PLAN[m].name + " mode · " + tfSummary(m));
}
document.querySelectorAll("#modeSeg button").forEach(b => b.addEventListener("click", () => setMode(b.dataset.mode, true)));

