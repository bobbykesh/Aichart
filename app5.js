window.addEventListener("resize", drawChart);

/* ================= boot ================= */
(function boot() {
  mode = "scalping";
  localStorage.setItem("chartAgentMode", "scalping");
  document.querySelectorAll("#modeSeg button").forEach(b => b.classList.toggle("on", b.dataset.mode === mode));
  try {
    const prov = localStorage.getItem("chartAgentProvider");
    if (prov && $("provider").querySelector(`option[value="${prov}"]`)) $("provider").value = prov;
    const keys = JSON.parse(localStorage.getItem("chartAgentKeys") || "{}");
    Object.keys(keys).forEach(k => { if ($(k)) $(k).value = keys[k]; });
  } catch (_) {}
  fillModels();
  const m = localStorage.getItem("chartAgentModel");
  if (m && document.querySelector(`#model option[value="${m}"]`)) $("model").value = m;
  $("customBox").style.display = $("provider").value === "custom" ? "block" : "none";
  updateProps();
  setMode(mode, false);
  probeServer();
  connectDeriv();
  drawChart();
  renderAccessBlock();
  renderGatePanel();
  // market status is not on the tick stream; re-read it so the block lifts by itself
  setInterval(refreshMarketStatus, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshMarketStatus(); });
})();

