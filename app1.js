function analyzeStructure(barsByTf, mode, livePrice, spread = 0, allowProvisional = true) {
  const plan = structurePlan(mode);

  const panels = {};
  for (const tf of [...new Set(Object.values(plan).filter(v => v != null))]) {
    const raw = barsByTf[tf] || [];
    const closed = raw.length > 1 ? raw.slice(0, -1) : raw;
    const forming = raw.length > 1 ? raw[raw.length - 1] : null;
    panels[tf] = analyzePanel(tf, closed, forming, livePrice, spread);
  }

  const htfPanel = panels[plan.htf];
  const ltfPanel = panels[plan.ltf];
  const rawHtf = barsByTf[plan.htf] || [];
  const closedHtf = rawHtf.length > 1 ? rawHtf.slice(0, -1) : rawHtf;
  const slopeInfo = computeSlopeTrend(closedHtf, 20);
  const D = slopeInfo.D;

  // The trigger and the knife guard run on the TIMING panel (M5 for intraday,
  // M15 for position). Scalping has no separate timing panel, so it falls back
  // to its LTF panel (M1).
  const timingTf = plan.timing != null ? plan.timing : plan.ltf;
  const timingPanel = panels[timingTf];
  const rawLtf = barsByTf[timingTf] || [];
  const closedLtf = rawLtf.length > 1 ? rawLtf.slice(0, -1) : rawLtf;
  const formingLtf = rawLtf.length > 1 ? rawLtf[rawLtf.length - 1] : null;
  const lastIdx = closedLtf.length - 1;

  const guard = closedLtf.length >= 2
    ? knifeGuardAt(closedLtf, formingLtf, timingPanel ? timingPanel.tr : [], lastIdx, D, spread, allowProvisional)
    : { active: false, reasons: [], lift_level: null, lift_dir: null, provisional: false };

  // Build 5-bar + forming display list
  const candles = [];
  const startDisp = Math.max(0, closedLtf.length - CONST.KNIFE_LOOKBACK);
  for (let i = startDisp; i < closedLtf.length; i++) {
    const bm = bodyMedAt(closedLtf, i);
    candles.push({ ...closedLtf[i], forming: false, stats: candleStats(closedLtf[i], bm) });
  }
  if (formingLtf) {
    const bm = bodyMedAt(closedLtf, closedLtf.length);
    candles.push({ ...formingLtf, forming: true, stats: candleStats(formingLtf, bm) });
  }

  // Timing-panel phase & trigger episode
  let phase = 'none';
  let trigger = null;
  let episode = null;
  const expiryBars = CONST.EXPIRY_BARS[mode] || 4;

  if (D !== 'none' && timingPanel && closedLtf.length >= 15 && timingPanel.avgRange != null) {
    const isUp = D === 'up';
    const ltfGov = timingPanel.governing || {};
    const ltfIntact = isUp ? timingPanel.state === 'UP_INTACT' : timingPanel.state === 'DOWN_INTACT';
    const ltfL1Lost = isUp
      ? (ltfGov.L1 && ltfGov.L1.status === 'lost') || timingPanel.state === 'BROKEN_UP' || timingPanel.state === 'DOWN_INTACT' || timingPanel.state === 'DOWN_WEAKENED' || timingPanel.state === 'RANGE'
      : (ltfGov.H1 && ltfGov.H1.status === 'lost') || timingPanel.state === 'BROKEN_DOWN' || timingPanel.state === 'UP_INTACT' || timingPanel.state === 'UP_WEAKENED' || timingPanel.state === 'RANGE';

    const extremeSwing = isUp ? ltfGov.H_star : ltfGov.L_star;
    let pullbackDepth = 0;
    let cancelLevel = null;
    if (extremeSwing) {
      let ext = isUp ? Infinity : -Infinity;
      for (let j = extremeSwing.i + 1; j < closedLtf.length; j++) {
        ext = isUp ? Math.min(ext, closedLtf[j].low) : Math.max(ext, closedLtf[j].high);
      }
      if (isFinite(ext)) {
        pullbackDepth = isUp ? extremeSwing.price - ext : ext - extremeSwing.price;
        cancelLevel = ext;
      }
    }

    if (ltfL1Lost) {
      phase = 'structure_broken';
      const lostSwing = isUp ? ltfGov.L1 : ltfGov.H1;
      if (lostSwing) {
        trigger = {
          direction: isUp ? 'LONG' : 'SHORT',
          type: 'reclaim',
          level: lostSwing.price,
          panel: timingTf,
          cancel_if: cancelLevel,
          stop_beyond: cancelLevel,
          expires_after: expiryBars,
        };
      }
    } else if (ltfIntact) {
      if (pullbackDepth < CONST.PULLBACK_MIN * timingPanel.avgRange) {
        phase = 'impulse';
      } else {
        phase = 'pullback';
        const anchor = extremeSwing
          ? ([...timingPanel.swings].reverse().find(s => s.i > extremeSwing.i && s.type === (isUp ? 'H' : 'L')) || extremeSwing)
          : null;
        if (anchor) {
          let level = anchor.price;
          for (let j = anchor.i + 1; j < closedLtf.length; j++) {
            level = isUp ? Math.max(level, closedLtf[j].high) : Math.min(level, closedLtf[j].low);
          }
          const lastC = closedLtf[lastIdx].close;
          const b = timingPanel.buf || 0;
          if (isUp ? level > lastC + b : level < lastC - b) {
            trigger = {
              direction: isUp ? 'LONG' : 'SHORT',
              type: 'resumption_break',
              level,
              panel: timingTf,
              cancel_if: cancelLevel,
              stop_beyond: cancelLevel,
              expires_after: expiryBars,
            };
          }
        }
      }
    }

    // Check if a trigger fired within FRESH_BARS
    if (trigger && !guard.active && !timingPanel.flags.price_beyond_unclosed) {
      const effLevel = guard.lift_level != null
        ? (isUp ? Math.max(trigger.level, guard.lift_level) : Math.min(trigger.level, guard.lift_level))
        : trigger.level;
      const side = isUp ? 'bull' : 'bear';
      for (let j = Math.max(0, closedLtf.length - CONST.FRESH_BARS); j < closedLtf.length; j++) {
        const b = bufAt(timingPanel.tr, j, spread);
        const bm = bodyMedAt(closedLtf, j);
        const cleared = isUp ? closedLtf[j].close > effLevel + b : closedLtf[j].close < effLevel - b;
        if (cleared && bodyLed(closedLtf[j], bm, side)) {
          phase = 'triggered';
          episode = { status: 'fired', fired_at: closedLtf[j].epoch, level: trigger.level };
          break;
        }
      }
    }
    if (trigger && !episode) {
      episode = { status: 'pending', armed_at: closedLtf[lastIdx].epoch, level: trigger.level, expires_after: expiryBars };
    }
  }

  return {
    panels,
    plan,
    phase,
    D,
    trend: slopeInfo,
    trigger,
    episode,
    guard,
    candles,
    structureText: formatStructureBlock(panels, plan, phase, D, trigger, episode, livePrice),
    fiveBarText: formatFiveBarBlock(timingTf, candles, guard, D, trigger, timingPanel ? timingPanel.buf : 0),
  };
}

function fmtT(epoch) {
  if (!epoch) return '--:--';
  const d = new Date(epoch * 1000);
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
}

function formatStructureBlock(panels, plan, phase, D, trigger, episode, livePrice) {
  const lines = ['## STRUCTURE (app-computed from closed bars - authoritative)'];
  const trendLabel = D === 'up' ? 'UP' : D === 'down' ? 'DOWN' : 'FLAT';
  const dWord = D === 'up' ? 'up' : D === 'down' ? 'down' : 'flat';
  const htfName = TF_LABEL[plan.htf] || String(plan.htf);
  const timingName = TF_LABEL[plan.timing != null ? plan.timing : plan.ltf] || String(plan.ltf);
  lines.push(`HTF · ${htfName}: Trend (slope) = ${trendLabel} (D = ${dWord}).`);
  const timing = panels[plan.timing != null ? plan.timing : plan.ltf];
  if (timing) {
    lines.push(`LTF · ${timingName}: phase ${phase}${livePrice != null ? ' | live ' + livePrice.toFixed(2) : ''}.`);
    if (trigger) {
      lines.push(`  Trigger (${trigger.type}): ${trigger.direction} @ ${trigger.level.toFixed(2)} | cancel if close beyond ${trigger.cancel_if != null ? trigger.cancel_if.toFixed(2) : 'n/a'} | expires after ${trigger.expires_after} closed ${timingName} bars.`);
    }
  }
  return lines.join('\n');
}

function formatFiveBarBlock(tf, candles, guard, D, trigger, buf) {
  const tfName = TF_LABEL[tf] || String(tf);
  const lines = [`## LAST ${CONST.KNIFE_LOOKBACK} CLOSED + FORMING CANDLES — LTF · ${tfName} (right-most is forming and can never confirm)`];
  for (const c of candles) {
    const tag = c.forming ? 'forming' : 'closed ';
    const s = c.stats;
    lines.push(`  ${tag} ${fmtT(c.epoch)} ${s.dir.padEnd(4)} O ${c.open.toFixed(2)} H ${c.high.toFixed(2)} L ${c.low.toFixed(2)} C ${c.close.toFixed(2)} | body ${(s.bodyPct * 100).toFixed(0)}% rng · ${s.bodyRatio.toFixed(2)}x med · close ${(s.closePos * 100).toFixed(0)}%`);
  }
  if (guard.active) {
    lines.push(`KNIFE GUARD (app-computed): VETO ACTIVE (${guard.reasons.join(', ')})${guard.provisional ? ' [PROVISIONAL - forming bar]' : ''}.`);
    if (guard.lift_level != null) {
      lines.push(`  Lift: closed ${tfName} bar ${guard.lift_dir} ${guard.lift_level.toFixed(2)} (+ buffer ${(buf || 0).toFixed(2)}).`);
    }
  } else {
    lines.push(`KNIFE GUARD (app-computed): no veto against ${D === 'none' ? 'either side' : D}.`);
  }
  return lines.join('\n');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CONST, median, computeTR, avgRangeAt, bodyMedAt, bufAt, computeThreeBarDisplacement,
    computeFiveBarDisplacement, atrOf, scalpingGate, displacementAlignment, DISPLACEMENT_BARS, DISPLACEMENT_ATR_MIN,
    candleStats, bodyLed, obviousCandle, rawPivots, buildSwings, classifySwings,
    levelStatus, analyzePanel, knifeGuardAt, analyzeStructure,
    formatStructureBlock, formatFiveBarBlock,
  };
}
"use strict";
/* ============================================================
   Chart Agent v7 — dynamic multi-timeframe modes
   Three setup modes, each fixing a panel set:
     scalping  M5 slope + M1 entry signal
     intraday  H1 bias    + M15 entry
     position  D1 trend   + H1 level + M15 timing
   The app renders every panel, stitches them into ONE image and
   sends that image with a prompt whose roles match the mode.
   ============================================================ */

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/* ================= MODE PLAN (the whole feature) ================= */
const TF_LABEL = { 60: "M1", 300: "M5", 900: "M15", 3600: "H1", 86400: "D1" };
const MODE_PLAN = {
  scalping: { name: "Scalping", panels: [
    { tf: 300, role: "HTF", hint: "bias and M5 level" },
    { tf: 60, role: "LTF", hint: "M1 candle close trigger" }
  ]},
  intraday: { name: "Intraday", panels: [
    { tf: 3600, role: "HTF", hint: "slope bias and session levels" },
    { tf: 900, role: "LTF", hint: "M15 structure level" },
    { tf: 300, role: "TIMING", hint: "M5 candle close trigger" }
  ]},
  position: { name: "Position", panels: [
    { tf: 86400, role: "HTF", hint: "D1 trend and major levels" },
    { tf: 3600, role: "LTF", hint: "H1 structure level" },
    { tf: 900, role: "TIMING", hint: "M15 candle close trigger" }
  ]}
};
const MODE_ROLE_TEXT = {
  scalping: `M5 slope sets direction. The last three closed M5 bars and last three closed M1 bars must each have net close-to-close displacement with that direction. The model reviews the chart for viability; no stop, target, or reward-to-risk is requested.`,
  intraday: `- HTF panel (H1): the app has already computed the H1 slope trend and put it in the STRUCTURE block. That is the bias — use it as given, never re-derive it. This panel also marks major session levels.
- LTF panel (M15): marks the level where price must be reacting.
- TIMING panel (M5): trigger only — closed M5 candle break/reclaim in the H1 direction.
- Minimum R:R to TP1: 1:2.0. Typical stop: 10-25 pips on forex, wider in points or dollars on metals, indices and crypto.`,
  position: `- HTF panel (D1): the app has already computed the D1 slope trend and put it in the STRUCTURE block. That is the bias — use it as given, never re-derive it. This panel also marks major levels.
- LTF panel (H1): marks the level being tested.
- TIMING panel (M15): trigger only — closed M15 candle break/reclaim.
- Minimum R:R to TP1: 1:3.0. Typical stop: 30-100 pips on forex, wider in points or dollars on metals, indices and crypto.`
};
let mode = "scalping";

/* ================= PROMPT (v7) ================= */
const PROMPT_TEMPLATE = `You are {brand}'s chart analyst. You are analysing {symbol} — {classLabel} — in {modeName} mode ({tfSummary}), as of {asOf}.

Your default answer is NO TRADE. A LONG or SHORT may only be emitted when every gate below passes.

## 1. ONE CALL
- verdict is exactly one of: "LONG", "SHORT", "NO TRADE".
- Never output both directions. Never output a second, alternative trade. Never output a list of trades.
- The opposite direction may appear only in flip, as a description of what would change the call. flip must not contain an entry, stop or target.
- If you cannot choose cleanly between LONG and SHORT, the verdict is "NO TRADE". Indecision is never resolved by offering both.

## 2. MARKET EXECUTION
- The only entry you may use is the live price supplied in the trader context.
- Every trade must be executable at that price right now, as a market order.
- Forbidden: limit orders, entry zones, "enter on a retest", "wait for a pullback into 371-372", pending or stop-entry orders, scaling ladders.
- Use the context last price verbatim as entry.price.
- If the only way this works is an entry away from the current price, put that level in not_viable.what_would_make_it_viable and return NO TRADE.

## 3. DON'T CHASE, DON'T WAIT FOR PERFECTION
- A pullback is a bonus, not a precondition. If the higher-timeframe structure is intact, the lower timeframe agrees, and your own printed numbers clear the R:R gate, take the trade at the current market price.
- Do not demand a full retrace to a level or a perfect tap of support. Real markets routinely turn after a shallow pullback; refusing every such entry is not caution, it is a missed trade.
- What still forbids the trade is the gates, not the absence of a perfect touch:
- C1 The move already ran: the level-to-TP1 distance is more than 3x the price-to-level distance.
- C2 There is no level to lean on: no swing or structure the stop can sit behind.
- C3 The stop cannot sit beyond the last 2-3 swing extremes at a sane distance.
- C4 TP1 is closer than 1.6x the stop distance, measured on the prices printed on the axis.
- C5 The timeframes disagree, or the chart is unclear.
- C6 The setup needs the current unfinished candle to close a certain way.
- Never say "wait for the retest", "enter on a pullback into X", or name an entry zone. Either the current price is tradeable or the verdict is NO TRADE.

## 4. PURE PRICE ACTION
- Read only price and time: swing highs and lows, breaks, rejections, body and wick balance, range expansion and contraction. These are level and stop anchors. The direction comes from the STRUCTURE block, not from reading patterns.
- Never cite or estimate indicators (RSI, MACD, EMA, moving averages, Bollinger, Stochastic, Ichimoku, volume, order flow), even if lines are drawn on the chart.
- Never name candlestick patterns. Describe the behaviour instead.

## 5. TIMEFRAME ROLES — {modeName}
The image contains {panelCount} labelled panels of the same instrument on different timeframes, top to bottom. Read them top-down and never average them together.
{roleLines}
- Prices printed on different panels come from the same instrument over different windows. Read each level off the panel it appears on and say which panel you read it from.
- The single verdict must be justified by the HTF panel first and only then timed by the LTF panel.

## 6. INSTRUMENT PROFILE — {profileTitle}
{profileBlock}

## 7. TREND IS GIVEN — DO NOT RE-DERIVE IT
- The trader context carries the STRUCTURE block. It contains the app-computed slope trend for the higher timeframe: "HTF · <TF>: Trend (slope) = UP | DOWN | FLAT (D = ...)", plus the lower-timeframe phase and trigger.
- That slope value is the single source of truth for direction. Never work out the direction yourself from the picture, never from candle shapes, never from swing highs and lows.
- UP means LONG only. DOWN means SHORT only. FLAT means NO TRADE.
- Swing highs and lows exist only as price anchors for levels and stops. Do not use them to decide direction, and do not restate the trend in your own words.

## 8. PROCEDURE
1. PANELS: identify each panel from its label and confirm the timeframe order.
2. TREND FIRST: take the direction straight from the STRUCTURE block. If it says FLAT, stop here and emit "NO TRADE".
3. LTF SECOND: read the lower panel only to time an entry in the given direction. If it contradicts, stop and go to step 9.
4. STRUCTURE: context.structure must match the STRUCTURE block — "up" when Trend is UP, "down" when Trend is DOWN, "range" when FLAT. Never override it.
5. LEVELS: up to 5 support or resistance levels, each tagged with the panel you read it from and its distance from the current price. The distance is arithmetic, not a guess: the level price minus the last price from the trader context, in the same decimal places the instrument uses. A level whose distance you cannot compute exactly does not go in the list. Never print a distance of 0.00000 unless the level sits exactly at the current price.
6. MARKET TEST: run C1 to C6 and the instrument profile above. If any fails, go to step 9.
7. If a trade survived, emit LONG or SHORT with market entry, stop, TP1 and the reasoning.
8. Otherwise emit "NO TRADE" with the reason and the exact price conditions that would make it tradeable.
9. FINAL CHECK: one verdict; the verdict direction matches the STRUCTURE block; LONG has stop below entry below TP1; SHORT has TP1 below entry below stop; RR matches your own numbers; no limit-style wording anywhere.

## 9. RISK
- Stop: beyond the last 2-3 swing extremes on the panel that governs the trade, plus the cost allowance in the instrument profile. Never arbitrary, never inside candle noise.
- TP1: the next opposing level you can read, or a measured move. Never a number with no anchor.
- Invalidation: the specific price that proves the idea wrong, stated separately from the stop.
- R:R is computed from your own printed numbers. Do not round up to reach the gate.

## 10. WRITING LIMITS
- why: max 1 sentence. context.summary and context.momentum: max 2 sentences each. flip, not_viable.reason and not_viable.what_would_make_it_viable: max 1 sentence each. Level and swing notes: max 6 words. timeframes reads: max 12 words each. Max 3 caveats.
- No filler, no restating the chart, no hedging paragraphs, no emoji, no markdown, no line breaks inside values.
- Never use: "guaranteed", "risk-free", "definitely", "can't lose", "sure thing".

## 11. OUTPUT CONTRACT (strict JSON, object only)
{
  "verdict": "LONG | SHORT | NO TRADE",
  "conviction": "high | medium | low",
  "instrument": { "class": "{class}", "assumption": "<one line: what you assumed and why>" },
  "mode": "{modeName}",
  "timeframes": { "htf": "<tf and what the HTF panel says>", "ltf": "<tf and what the LTF panel says>", "timing": "<tf and what the timing panel says, or empty>" },
  "context": { "structure": "up | down | range", "summary": "<max 2 sentences>", "momentum": "<max 2 sentences, bodies, wicks and range only>", "last_candle": "open | closed | unknown" },
  "levels": [ { "tf": "<panel timeframe>", "type": "support | resistance", "price": "<price>", "distance": "<from current price>", "note": "<max 6 words>" } ],
  "entry": { "type": "MARKET", "price": "<the context last price>" },
  "risk": { "stop": "<price>", "stop_reason": "<1 sentence>", "invalidation": "<price plus what it means>" },
  "targets": { "tp1": "<price>", "rr": "<e.g. 1.8>", "runner": "<1 sentence or empty>" },
  "horizon": "minutes | hours | session | days",
  "why": "<1 sentence>",
  "flip": "<1 sentence, what would change the call - never a trade>",
  "not_viable": { "reason": "<1 sentence>", "what_would_make_it_viable": "<price-anchored conditions>" },
  "caveats": ["<max 3, specific>"],
  "disclaimer": "Educational chart analysis only - not financial advice."
}
Field rules: levels are always required, even on NO TRADE. context.structure must mirror the STRUCTURE block slope trend ("up" for UP, "down" for DOWN, "range" for FLAT) - it is a restatement, never a fresh judgement. instrument.class is "{class}" because that is the instrument selected; if the panels clearly show something other, keep the class, and say so in instrument.assumption and in caveats. entry is MARKET only and its price is the last price from the trader context. When verdict is "NO TRADE", entry, risk, targets and horizon are null and not_viable is specific. When verdict is "LONG" or "SHORT", not_viable is null. Return the JSON object only - no prose before or after it.

## 12. TONE
Terse, specific, decisive. A three-line answer that is right beats a page that hedges. If the honest answer is to wait, say "NO TRADE" and name the price that would change it.`;

/* ================= instrument asset classes ================= */
/* Deriv tags every instrument with market / submarket. This build lists REAL
   markets only: spot forex, spot metals, crypto and cash indices. Deriv's
   synthetic / derived indices (market "synthetic_index": Volatility, Boom/
   Crash, Step, Jump, Range, Bull/Bear) and the basket symbols are excluded by
   assetClassOf() -> no entry in ASSET_CLASSES -> not listed.
   Each class carries its own prompt profile, because price precision, session
   behaviour and stop sizing differ sharply between them. */
const ASSET_CLASSES = {
  forex: {
    label: "Forex", group: "Forex pairs", chip: "Forex", noun: "spot forex pair",
    profileTitle: "FOREX",
    profile: `- Spot forex trades in sessions; liquidity and spreads change around rollovers and session transitions.
- Most pairs print 5 decimals (JPY crosses 3). Every price you output must sit inside that precision; do not round to a shorter quote.
- Visible session highs/lows, prior-day highs/lows, and nearby price reactions may support or weaken the setup.
- Distance is normally spoken in pips. Typical real-market stop: 5-15 pips (Scalping), 10-25 pips (Intraday), 30-100 pips (Position).
- If the trader context says the pair is closed, return NO TRADE.`
  },
  metals: {
    label: "Metals", group: "Metals", chip: "Metals", noun: "spot metal",
    profileTitle: "SPOT METALS (GOLD, SILVER, PLATINUM, PALLADIUM)",
    profile: `- Spot metals are quoted in US dollars per ounce: Gold 2 decimals, Silver 4, Platinum and Palladium 2. Match that precision exactly — a 3-decimal print on Gold is a formatting error.
- Gold and Silver trade from Sunday evening to Friday evening but thin out between the New York close and the Asian open; spreads widen sharply at that break and around US data releases.
- Conventionally one "pip" on Gold is 0.10 and on Silver 0.01, but traders speak in dollars. State levels in dollars and decimals, not in forex pips.
- Metals trend hard and then consolidate. Candle ranges are far larger than on forex, so a forex-sized stop is meaningless here; the stop has to clear the wick noise on the entry timeframe.
- Prior-day high/low, visible session extremes and round dollar numbers (e.g. whole dollars on Gold) are the strongest anchors.
- If the trader context says the market is closed, return NO TRADE.`
  },
  crypto: {
    label: "Crypto", group: "Crypto", chip: "Crypto", noun: "crypto pair",
    profileTitle: "CRYPTO (BTC/USD, ETH/USD)",
    profile: `- Crypto trades 24/7, weekends included. There is no session open, session close or fixing time to lean on — never invent one.
- BTC/USD prints 3 decimals and ETH/USD 5 in this feed. Match that precision.
- Weekend and overnight liquidity is thinner: slippage is wider and ranges can expand with no scheduled catalyst. Do not call a move "news driven" unless the context says so.
- There is no meaningful "pip". Express distance in dollars and in percent of price.
- Stops must clear the wide wick noise of the entry timeframe; a stop inside the last candle's range will be swept.
- Never reference halving, ETF flows, funding or macro events that are not in the supplied context.`
  },
  indices: {
    label: "Indices", group: "Indices", chip: "Indices", noun: "cash index",
    profileTitle: "CASH INDICES",
    profile: `- These are cash index quotes (US 500, US Tech 100, Wall Street 30, UK 100, Germany 40, France 40, Euro 50, Swiss 20, Netherlands 25, Japan 225, Hong Kong 50, Australia 200), each printed to 2 decimals.
- Every index has its own cash session and a daily maintenance break; outside those hours the quote is stale or closed. If the trader context says the market is closed, return NO TRADE.
- The first and last minutes of a cash session behave differently from the middle — spreads widen and stops get swept. Say so if the levels you read sit on that edge.
- Distance is in index points, not pips. Express it in points and in percent of price.
- Prior-day high/low, the visible overnight range and round index levels are the strongest anchors. Never invent futures levels, VWAP or pre-market prints that are not on the panels.`
  }
};
const ASSET_ORDER = ["forex", "metals", "crypto", "indices"];
const FX_CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD", "SGD", "HKD", "NOK", "SEK", "MXN", "ZAR", "PLN", "TRY", "CNH", "CZK", "HUF", "DKK", "ILS", "THB", "AED", "SAR"]);
const METAL_ROOTS = ["XAU", "XAG", "XPT", "XPD"];

function codeOf(value) {
  const item = value && typeof value === "object" ? value : null;
  const raw = item ? (item.symbol || item.underlying_symbol || item.display_name || "") : String(value || "");
  return String(raw).toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function decimalsFromPip(pip) {
  const n = Number(pip);
  if (!isFinite(n) || n <= 0) return null;
  const s = n.toFixed(8).replace(/0+$/, "");
  const i = s.indexOf(".");
  return i === -1 ? 0 : s.length - i - 1;
}
function assetClassOf(value) {
  const item = value && typeof value === "object" ? value : null;
  const market = item ? String(item.market || item.underlying_symbol_type || "").toLowerCase() : "";
  const sub = item ? String(item.submarket || "").toLowerCase() : "";
  const code = codeOf(item || value);
  // synthetic / derived first: the feed labels baskets the same way
  if (/synthetic|basket/.test(market) || /synthetic|basket/.test(sub)) return "synthetic";
  if (/forex|foreign exchange/.test(market)) return "forex";
  if (/commodit/.test(market)) {
    const metal = /metal/.test(sub) || METAL_ROOTS.some(r => code.indexOf(r) !== -1);
    return metal ? "metals" : "commodity";
  }
  if (/crypto/.test(market)) return "crypto";
  if (/indices|index/.test(market)) return "indices";
  if (market) return "unknown";
  // no market tag from the feed: fall back to the code / display name itself
  if (METAL_ROOTS.some(r => code.indexOf(r) !== -1) || /GOLD|SILVER|PLATINUM|PALLADIUM/.test(code)) return "metals";
  if (/BTC|ETH/.test(code)) return "crypto";
  const cur = code.replace(/^FRX/, "");
  if (cur.length === 6 && FX_CURRENCIES.has(cur.slice(0, 3)) && FX_CURRENCIES.has(cur.slice(3, 6)) && cur.slice(0, 3) !== cur.slice(3, 6)) return "forex";
  return "unknown";
}
function isListedInstrument(value) { return !!ASSET_CLASSES[assetClassOf(value)]; }
function isForexPair(value) { return assetClassOf(value) === "forex"; }
function classifyInstrument(sym, props) {
  const cls = assetClassOf(props || sym);
  return ASSET_CLASSES[cls] ? cls : "unknown";
}
function classMeta(cls) { return ASSET_CLASSES[cls] || null; }
function classLabelText(cls) {
  const m = ASSET_CLASSES[cls];
  return m ? "a " + m.noun : "an unconfirmed real-market instrument";
}

const CLASS_DISCLAIMER = {
  forex: "Forex trading involves leverage; spreads and execution can change around sessions and fast markets.",
  metals: "Spot metals are leveraged and can gap across the daily break and data releases; spreads widen when liquidity thins.",
  crypto: "Crypto trades 24/7 with thinner weekend liquidity; slippage and spreads can widen without warning.",
  indices: "Cash indices follow set sessions and can gap between them; spreads widen at the open and the close.",
  unknown: "Confirm this instrument is tradable on your account before using the analysis."
};

