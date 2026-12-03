// Chart Agent — Deriv data relay (Vercel serverless)
// The browser can't always open a WebSocket to Deriv (ad-blockers, privacy
// extensions, network filters → close code 1006), and Deriv blocks the legacy
// hosts (ws.derivws.com / ws.binaryws.com) from datacenter/US IPs (HTTP 520).
//
// Primary endpoint = the SAME feed charts.deriv.com uses:
//   wss://api-core.deriv.com/options/v1/ws/public   (no app_id required)
// Verified reachable from datacenter IPs; protocol identical for the calls
// we make (ticks_history candles/ticks, active_symbols brief).
//
// Response differences handled below:
//   - new API rejects `product_type` on active_symbols (legacy accepts it)
//   - new API renames fields: symbol → underlying_symbol,
//     display_name → underlying_symbol_name  (we normalize back)

export const maxDuration = 30;

const ALLOWED_KEYS = ["active_symbols", "ticks_history"];
const TICKS_HISTORY_OPTS = ["count", "granularity", "style", "end", "start"];
const DERIV_ENDPOINTS = [
  "wss://api-core.deriv.com/options/v1/ws/public",
  "wss://api.derivws.com/trading/v1/options/ws/public",
  "wss://ws.derivws.com/websockets/v3?app_id=1089",
  "wss://ws.binaryws.com/websockets/v3?app_id=1089"
];

function host(u) {
  try { return new URL(u).host; } catch (_) { return u; }
}
function isLegacy(url) {
  return url.indexOf("websockets/v3") !== -1;
}

function callDeriv(url, payload, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let ws;
    let done = false;
    let lastErr = "";
    const finish = (err, data) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (ws) ws.close(); } catch (_) {}
      if (err) reject(err);
      else resolve(data);
    };
    const timer = setTimeout(
      () =>
        finish(
          new Error(
            host(url) + ": timeout " + timeoutMs + "ms" + (lastErr ? " (last: " + lastErr + ")" : "")
          )
        ),
      timeoutMs
    );
    try {
      ws = new WebSocket(url);
    } catch (e) {
      finish(new Error(host(url) + ": construct failed — " + ((e && e.message) || e)));
      return;
    }
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify(Object.assign({}, payload, { req_id: 1 })));
      } catch (e) {
        finish(new Error(host(url) + ": send failed — " + ((e && e.message) || e)));
      }
    };
    ws.onmessage = (ev) => {
      // Deriv keeps connections alive with a plain-text "ping" — must answer "pong"
      if (ev.data === "ping") {
        try { ws.send("pong"); } catch (_) {}
        return;
      }
      let m;
      try { m = JSON.parse(ev.data); } catch (_) { return; }
      // One request per fresh socket: first JSON frame is the reply
      if (m.error) {
        finish(new Error(host(url) + ": Deriv error — " + (m.error.message || "unknown")));
        return;
      }
      finish(null, m);
    };
    // Capture the real reason from the error event, but finish on CLOSE:
    // the close event carries the code (1006 = dropped before handshake).
    ws.onerror = (ev) => {
      lastErr = ev && ev.error && ev.error.message ? ev.error.message : "error event";
    };
    ws.onclose = (e) => {
      if (done) return;
      const code = e && e.code !== undefined ? e.code : "?";
      const reason = e && e.reason ? " reason=" + e.reason : "";
      finish(
        new Error(
          host(url) + ": closed code=" + code + reason + (lastErr ? " err=" + lastErr : "")
        )
      );
    };
  });
}

async function probeHttps() {
  // Reachability probe against the PRIMARY (new) endpoint first.
  try {
    const r = await fetch("https://api-core.deriv.com/options/v1/ws/public", {
      method: "HEAD",
      signal: AbortSignal.timeout(5000)
    });
    return "HEAD=" + r.status;
  } catch (e) {
    return "HEAD failed: " + ((e && e.message) || e);
  }
}

// New API: symbol fields renamed + product_type not allowed on active_symbols.
// The relay used to filter to forex only; that silently deleted Gold, Silver,
// crypto and the cash indices from the picker even though the feed carries
// them. It now keeps every REAL market: spot forex, spot metals, crypto and
// cash indices. Deriv's synthetic/derived indices (market "synthetic_index")
// and the basket symbols stay out, matching the browser-side filter in
// index.single.html (assetClassOf / ASSET_CLASSES).
const REAL_MARKETS = new Set(["forex", "commodities", "cryptocurrency", "indices"]);
const FX_CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD", "SGD", "HKD", "NOK", "SEK", "MXN", "ZAR", "PLN", "TRY", "CNH", "CZK", "HUF", "DKK", "ILS", "THB", "AED", "SAR"]);
const METAL_ROOTS = ["XAU", "XAG", "XPT", "XPD"];

function codeOf(s) {
  const raw = (s && (s.symbol || s.underlying_symbol || s.display_name)) || "";
  return String(raw).toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function isRealMarket(s) {
  const market = String((s && (s.market || s.underlying_symbol_type)) || "").toLowerCase();
  const sub = String((s && s.submarket) || "").toLowerCase();
  if (/synthetic|basket/.test(market) || /synthetic|basket/.test(sub)) return false;
  if (REAL_MARKETS.has(market)) return true;
  if (market) return false;
  // no market tag: fall back to the symbol itself
  const code = codeOf(s);
  if (METAL_ROOTS.some((r) => code.indexOf(r) !== -1)) return true;
  if (/BTC|ETH/.test(code)) return true;
  const cur = code.replace(/^FRX/, "");
  return (
    cur.length === 6 &&
    FX_CURRENCIES.has(cur.slice(0, 3)) &&
    FX_CURRENCIES.has(cur.slice(3, 6)) &&
    cur.slice(0, 3) !== cur.slice(3, 6)
  );
}
function normalizeSymbols(data) {
  const list = data && data.active_symbols;
  if (!Array.isArray(list)) return data;
  for (const s of list) {
    if (!s.symbol && s.underlying_symbol) {
      s.symbol = s.underlying_symbol;
      s.display_name = s.underlying_symbol_name || s.underlying_symbol;
    }
    s.market = s.market || s.underlying_symbol_type || "";
    // the browser uses pip_size to pick quote precision (Gold 2dp, BTC 3dp,
    // EUR/USD 5dp) — carry it through the relay
    if (s.pip_size === undefined && s.pip !== undefined) s.pip_size = s.pip;
    if (s.is_tradable === undefined && s.exchange_is_open !== undefined)
      s.is_tradable = s.exchange_is_open === 1 && !s.is_trading_suspended;
  }
  data.active_symbols = list.filter(isRealMarket);
  return data;
}

async function callDerivFallback(payload) {
  const errors = [];
  for (const url of DERIV_ENDPOINTS) {
    // Build a per-endpoint payload: new API rejects product_type on active_symbols.
    let p = payload;
    if (!isLegacy(url) && p && p.active_symbols && p.product_type) {
      p = Object.assign({}, p);
      delete p.product_type;
    }
    try {
      const data = await callDeriv(url, p);
      return normalizeSymbols(data);
    } catch (e) {
      errors.push(String((e && e.message) || e));
    }
  }
  const probe = await probeHttps();
  throw new Error(probe + " | " + errors.join(" | "));
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "GET only" });
  }
  let payload;
  try {
    payload = JSON.parse(String(req.query.payload || ""));
  } catch (_) {
    return res.status(400).json({ error: "payload must be URL-encoded JSON" });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return res.status(400).json({ error: "payload must be an object" });
  }
  const key = ALLOWED_KEYS.find((k) =>
    Object.prototype.hasOwnProperty.call(payload, k)
  );
  if (!key) {
    return res
      .status(400)
      .json({ error: "payload must contain one of: " + ALLOWED_KEYS.join(", ") });
  }

  // Rebuild a minimal, whitelisted request — never forward arbitrary fields
  const clean = { [key]: payload[key] };
  if (key === "ticks_history") {
    for (const k of TICKS_HISTORY_OPTS) {
      if (payload[k] !== undefined) clean[k] = payload[k];
    }
  }
  if (key === "active_symbols" && payload.product_type) {
    clean.product_type = payload.product_type;
  }

  try {
    const data = await callDerivFallback(clean);
    res.setHeader("Cache-Control", "s-maxage=1, stale-while-revalidate=5");
    return res.status(200).json({ ok: true, data });
  } catch (e) {
    return res.status(502).json({ ok: false, error: String((e && e.message) || e) });
  }
}
