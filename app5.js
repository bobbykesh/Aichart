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
  // the model's own pivots — the app computed none
  if (Array.isArray(obj.pivots) && obj.pivots.length) {
    const rows = obj.pivots.slice(0, 8).map(pv => {
      const tf = pv && pv.tf ? esc(String(pv.tf)) : "";
      const ty = pv && pv.type ? esc(String(pv.type)) : "";
      const price = pv && Number.isFinite(Number(pv.price)) ? esc(fmtPrice(Number(pv.price))) : "—";
      const when = pv && pv.time ? esc(String(pv.time)) : "";
      return `<div class="model-read-row"><span class="mrk">${tf} ${ty}</span><span class="mrv">${price}${when ? " · " + when : ""}</span></div>`;
    }).join("");
    html += `<div class="model-read"><div class="model-read-head">Pivots found by the model${obj.pivot_rule ? " · " + esc(String(obj.pivot_rule).slice(0, 120)) : ""}</div>${rows}</div>`;
  }
  const tr = (obj.trend_read && typeof obj.trend_read === "object") ? obj.trend_read : null;
  if (tr) {
    const bits = [];
    if (tr.htf) bits.push(`<div class="model-read-row"><span class="mrk">Trend</span><span class="mrv">${esc(String(tr.htf).slice(0, 300))}</span></div>`);
    if (tr.break_level !== null && tr.break_level !== undefined && Number.isFinite(Number(tr.break_level)))
      bits.push(`<div class="model-read-row"><span class="mrk">Structure breaks at</span><span class="mrv">${esc(fmtPrice(Number(tr.break_level)))}</span></div>`);
    if (tr.summary) bits.push(`<div class="model-read-row"><span class="mrk">Read</span><span class="mrv">${esc(String(tr.summary).slice(0, 200))}</span></div>`);
    if (obj.structure_notes) bits.push(`<div class="model-read-row"><span class="mrk">Structure</span><span class="mrv">${esc(String(obj.structure_notes).slice(0, 300))}</span></div>`);
    if (obj.momentum) bits.push(`<div class="model-read-row"><span class="mrk">Momentum</span><span class="mrv">${esc(String(obj.momentum).slice(0, 300))}</span></div>`);
    if (obj.atr && Number.isFinite(Number(obj.atr.value)))
      bits.push(`<div class="model-read-row"><span class="mrk">ATR (model's)</span><span class="mrv">${esc(fmtPrice(Number(obj.atr.value)))}${obj.atr.tf ? " on " + esc(String(obj.atr.tf)) : ""}</span></div>`);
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

$("refreshChart").addEventListener("click", () => {
  if (derivMode === "relay") relayCandles();
  else if (ws && ws.readyState === 1) fetchPanels();
  toast("Charts refreshed");
});
$("go").addEventListener("click", () => analyze(false));
$("inst").addEventListener("change", e => subscribeInstrument(e.target.value));
$("provider").addEventListener("change", () => {
  $("customBox").style.display = $("provider").value === "custom" ? "block" : "none";
  fillModels();
  localStorage.setItem("chartAgentProvider", $("provider").value);
  localStorage.setItem("chartAgentModel", $("model").value);
  toast("Settings saved in this browser");
});
["model", "apiKey", "customUrl", "customKey", "customModel"].forEach(id => {
  $(id).addEventListener("change", () => {
    localStorage.setItem("chartAgentProvider", $("provider").value);
    localStorage.setItem("chartAgentModel", $("model").value);
    localKeyPrefs();
    toast("Settings saved in this browser");
  });
});
function localKeyPrefs() {
  const keep = {};
  ["apiKey", "customUrl", "customKey", "customModel"].forEach(id => { if ($(id).value) keep[id] = $(id).value; });
  localStorage.setItem("chartAgentKeys", JSON.stringify(keep));
}
