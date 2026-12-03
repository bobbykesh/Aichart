// Chart Agent — server-side AI relay.
// Routes a chart + prompt to Gemini (AI Studio) or OpenRouter, adds the daily
// top-down context server-side when the browser could not fetch it, and never
// leaks keys to the page.

// Gemma 4 31B needs ~35-60s for a contract-sized reply, so allow the full
// function budget instead of the 60s default.
export const config = { maxDuration: 300 };

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const DERIV_WS = "wss://api-core.deriv.com/options/v1/ws/public";

const DEFAULT_MODEL = {
  gemini: "gemma-4-31b-it",
  openrouter: "google/gemma-4-31b-it:free"
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  const geminiKey = process.env.GEMINI_API_KEY || "";
  const openrouterKey = process.env.OPENROUTER_API_KEY || "";

  if (req.method === "GET") {
    res.status(200).json({
      hasKey: Boolean(geminiKey || openrouterKey),
      hasGemini: Boolean(geminiKey),
      hasOpenRouter: Boolean(openrouterKey),
      defaultModel: DEFAULT_MODEL
    });
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  body = body || {};

  const { prompt = "", image = {}, daily = null, symbolCode = "", mode = "scalping" } = body;
  const provider = body.provider === "openrouter" ? "openrouter" : "gemini";
  const model = String(body.model || "").trim() || DEFAULT_MODEL[provider];

  if (!prompt.trim()) { res.status(400).json({ error: "Missing prompt" }); return; }
  if (!image || !image.b64 || !image.mime) { res.status(400).json({ error: "Missing image" }); return; }

  const key = provider === "openrouter" ? openrouterKey : geminiKey;
  if (!key) {
    res.status(500).json({
      error: provider === "openrouter"
        ? "OPENROUTER_API_KEY is not set"
        : "GEMINI_API_KEY is not set"
    });
    return;
  }

  // Daily context remains available for the hidden, future modes. Scalping uses
  // only its M5/M1 setup context, so keep the daily block out of those calls.
  let dailyBars = mode !== "scalping" && Array.isArray(daily) && daily.length ? daily : null;
  if (mode !== "scalping" && !dailyBars && symbolCode) {
    try { dailyBars = await fetchDailyBars(symbolCode); } catch (_) { dailyBars = null; }
  }
  const fullPrompt = dailyBars && dailyBars.length
    ? prompt + dailyPromptBlock(dailyBars)
    : prompt;

  const run = (p) => provider === "openrouter"
    ? callOpenRouter(openrouterKey, model, p, image)
    : callGemini(geminiKey, model, p, image);

  const STRICT = "\n\nOUTPUT ONLY THE JSON OBJECT: no reasoning, no notes, no preamble, no markdown. Start with { and end with }.";

  try {
    let raw = await run(fullPrompt);
    if (!jsonBody(raw)) {
      // the model narrated and ran out of room - ask once more, harder
      const retry = await run(fullPrompt + STRICT);
      if (jsonBody(retry)) raw = retry;
      else if (retry.length > raw.length) raw = retry;
    }
    res.status(200).json({ text: tidy(raw) });
  } catch (e) {
    const status = e && e.status ? e.status : 500;
    res.status(status).json({ error: (e && e.message) || "Analysis failed" });
  }
}

/* ---------------------------- output tidy ----------------------------- */
// Gemma sometimes narrates its reasoning before the object. If the reply
// contains a valid JSON object, send only that; otherwise pass the text through
// untouched so the page can still try to repair it.
function jsonBody(text) {
  const t = String(text == null ? "" : text).replace(/```(?:json)?/gi, "").trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a === -1 || b <= a) return null;
  const body = t.slice(a, b + 1);
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === "object") return body;
  } catch (_) {}
  return null;
}
function tidy(text) {
  return jsonBody(text) || String(text == null ? "" : text);
}

/* ------------------------------- Gemini ------------------------------- */

async function callGemini(key, model, prompt, image) {
  const url = `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const payload = (cfg) => ({
    contents: [{
      parts: [
        { text: prompt },
        { inline_data: { mime_type: image.mime, data: image.b64 } }
      ]
    }],
    ...(cfg ? { generationConfig: cfg } : {})
  });
  const post = (cfg) => fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload(cfg))
  });

  const ladder = [
    { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: "application/json" },
    { temperature: 0.1, maxOutputTokens: 4096 },
    { temperature: 0.1 },
    null
  ];

  let rung = 0;
  let lastData = null;
  while (rung < ladder.length) {
    let res;
    try {
      res = await post(ladder[rung]);
    } catch (e) {
      throw Object.assign(new Error("Could not reach Gemini"), { status: 502 });
    }
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (res.ok) return readGeminiText(data);
    if (res.status === 400 && rung < ladder.length - 1) { rung++; continue; }
    lastData = data;
    if (isTransient(res.status, data)) {
      // three rounds of backoff on overload / rate limits
      for (let round = 0; round < 3; round++) {
        await sleep(2000 * (round + 1));
        const again = await post(ladder[rung]);
        let d2 = null;
        try { d2 = await again.json(); } catch (_) { d2 = null; }
        if (again.ok) return readGeminiText(d2);
        lastData = d2;
        if (!isTransient(again.status, d2)) {
          throw asError(again.status, d2);
        }
      }
    }
    throw asError(res.status, data);
  }
  throw asError(400, lastData);
}

function readGeminiText(data) {
  const cand = data && data.candidates && data.candidates[0];
  if (cand && cand.finishReason === "SAFETY") throw withStatus("The model declined this picture", 400);
  const parts = (cand && cand.content && cand.content.parts) || [];
  const text = parts.map((p) => p.text || "").join("").trim();
  if (!text) throw withStatus("Empty response from Gemini", 502);
  return text;
}

/* ----------------------------- OpenRouter ----------------------------- */
// Strictly per the guide: POST https://openrouter.ai/api/v1/chat/completions
// Authorization: Bearer $OPENROUTER_API_KEY, JSON body, non-stream response
// read from choices[0].message.content.

async function callOpenRouter(key, model, prompt, image) {
  const body = {
    model,
    temperature: 0.1,
    max_tokens: 4096,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.b64}` } }
        ]
      }
    ]
  };

  let lastStatus = 0;
  let lastData = null;

  for (let round = 0; round < 3; round++) {
    let res;
    try {
      res = await fetch(OPENROUTER_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      });
    } catch (_) {
      throw withStatus("Could not reach OpenRouter", 502);
    }

    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }

    if (res.ok) {
      const text = data && data.choices && data.choices[0] &&
        data.choices[0].message && data.choices[0].message.content;
      const out = typeof text === "string" ? text.trim() : "";
      if (!out) throw withStatus("Empty response from OpenRouter", 502);
      return out;
    }

    lastStatus = res.status;
    lastData = data;

    // 429 rate limited / 502 upstream failure -> back off and retry
    if (res.status === 429 || res.status >= 500) {
      await sleep(2000 * (round + 1));
      continue;
    }
    break;
  }

  throw asError(lastStatus, lastData);
}

function orMessage(data) {
  const e = data && data.error;
  if (!e) return "";
  return typeof e === "string" ? e : (e.message || JSON.stringify(e));
}

function asError(status, data) {
  const detail = orMessage(data);
  const map = {
    400: "The model rejected the request (unsupported parameter)",
    401: "Invalid OpenRouter key",
    402: "Insufficient OpenRouter credits",
    403: "OpenRouter spend limit reached or key disabled",
    404: "Unknown model or no provider available",
    429: "OpenRouter rate limit — try again shortly",
    502: "Upstream generation failed (not billed)"
  };
  // Prefer the plain-language reason so the page can map it to friendly text;
  // the provider's raw wording is only a fallback.
  const msg = map[status] || detail || "The AI service couldn't finish this request";
  return withStatus(msg, status || 502);
}

function withStatus(message, status) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function isTransient(status, data) {
  if (status === 429 || (status >= 500 && status !== 501)) return true;
  const m = JSON.stringify(data || "").toLowerCase();
  return /overloaded|exhausted|quota|rate.?limit|unavailable|temporar|try again later/.test(m);
}

/* ------------------------- daily top-down context ------------------------- */

function dailyPromptBlock(bars) {
  const rows = bars.slice(-60).map((b) => {
    const d = new Date(Number(b.epoch) * 1000).toISOString().slice(0, 10);
    return `${d} O=${b.open} H=${b.high} L=${b.low} C=${b.close}`;
  }).join("\n");
  return `\n\n## TOP-DOWN DAILY CONTEXT\nDaily OHLC for this instrument (oldest to newest), for price levels and range position only:\n${rows}\nUse these bars only to read daily levels (prior day high and low, where price sits in the daily range). Direction is NOT decided here: the STRUCTURE block's slope trend stays the single source of truth for direction, so never re-derive a bias from these daily bars. If this section is missing, continue with the image alone.`;
}

// Fetches daily candles straight from Deriv's public options socket.
async function fetchDailyBars(symbol) {
  const WS = globalThis.WebSocket;
  if (!WS) return null;

  return await new Promise((resolve) => {
    let done = false;
    let sock;
    const finish = (val) => {
      if (done) return;
      done = true;
      try { sock && sock.close(); } catch (_) {}
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 6500);

    try {
      sock = new WS(DERIV_WS);
    } catch (_) {
      clearTimeout(timer);
      resolve(null);
      return;
    }

    sock.addEventListener("open", () => {
      try {
        sock.send(JSON.stringify({ ticks_history: symbol, count: 60, granularity: 86400, style: "candles", end: "latest" }));
      } catch (_) { clearTimeout(timer); finish(null); }
    });

    sock.addEventListener("message", (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (_) { return; }
      if (m && m.msg_type === "ping") {
        try { sock.send(JSON.stringify({ pong: 1 })); } catch (_) {}
        return;
      }
      if (m && m.candles) {
        clearTimeout(timer);
        finish(m.candles.map((c) => ({
          epoch: Number(c.epoch), open: Number(c.open), high: Number(c.high),
          low: Number(c.low), close: Number(c.close)
        })));
      } else if (m && m.error) {
        clearTimeout(timer);
        finish(null);
      }
    });

    sock.addEventListener("error", () => { clearTimeout(timer); finish(null); });
    sock.addEventListener("close", () => { clearTimeout(timer); finish(null); });
  });
}
