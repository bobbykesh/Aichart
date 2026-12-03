window.addEventListener("resize", drawChart);

/* ================= boot ================= */
(function boot() {
  const savedMode = localStorage.getItem("chartAgentMode");
  if (savedMode && MODE_PLAN[savedMode]) mode = savedMode;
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
})();

