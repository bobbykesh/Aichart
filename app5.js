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
