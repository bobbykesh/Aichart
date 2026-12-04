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
