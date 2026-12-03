
// Pure structure & knife-guard engine (STRUCTURE-ENGINE-SPEC.md)
// Shared between browser (inlined by build.py) and Node tests.

const CONST = {
  PIVOT_K: 3,              // bars each side of a pivot; confirmed after k closed bars
  AVG_RANGE_N: 20,         // median true range window
  BODY_MED_N: 10,          // median body window, excludes the judged bar
  SWING_MIN_RANGE: 1.5,    // leg to previous opposite swing must be >= 1.5 x avgRange
  EQ_TOL: 0.10,            // equal-level tolerance, x avgRange
  BREAK_BUF_RANGE: 0.10,   // close must clear a level by max(spread, 0.10 x avgRange)
  PULLBACK_MIN: 1.0,       // pullback depth, x avgRange, before phase is "pullback"
  BODY_LED_PCT: 0.50,      // body >= 50% of range
  OUTER_THIRD: 1 / 3,      // close in outer third of range
  KNIFE_RATIO: 1.4,        // obvious counter candle: body >= 1.4 x median body(10)
  KNIFE_LOOKBACK: 5,       // closed bars scanned for an obvious counter candle
  PERSIST_BARS: 3,         // net-move check window
  PERSIST_RANGE: 1.5,      // net move against D >= 1.5 x avgRange vetoes
  FRESH_BARS: 2,           // a confirming bar must be among the last 2 closed bars
  EXPIRY_BARS: { scalping: 6, intraday: 4, position: 4 }, // timing bars; position uses H1 bars
  MIN_RR: { scalping: 1.5, intraday: 2.0, position: 3.0 }, // minimum R:R to TP1 by style
  MIN_SWINGS_PER_TYPE: 2,
};

function median(arr) {
  if (!arr || !arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function computeTR(bars) {
  const tr = new Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const h = bars[i].high, l = bars[i].low;
    if (i === 0) {
      tr[i] = h - l;
    } else {
      const pc = bars[i - 1].close;
      tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    }
  }
  return tr;
}

function avgRangeAt(tr, i) {
  const start = Math.max(0, i - CONST.AVG_RANGE_N);
  const win = tr.slice(start, i);
  if (win.length < 10) return null;
  return median(win);
}

function bodyMedAt(bars, i) {
  const start = Math.max(0, i - CONST.BODY_MED_N);
  const win = [];
  for (let j = start; j < i; j++) {
    win.push(Math.abs(bars[j].close - bars[j].open));
  }
  if (!win.length) return null;
  return median(win);
}

function bufAt(tr, i, spread) {
  const a = avgRangeAt(tr, i);
  const sp = spread || 0;
  return a == null ? sp : Math.max(sp, CONST.BREAK_BUF_RANGE * a);
}

function candleStats(bar, bMed) {
  const range = bar.high - bar.low;
  if (range <= 0) return { flat: true, dir: 'doji', bodyPct: 0, closePos: 0.5, bodyRatio: 0, range: 0, body: 0 };
  const body = Math.abs(bar.close - bar.open);
  const dir = bar.close > bar.open ? 'bull' : bar.close < bar.open ? 'bear' : 'doji';
  const bodyPct = body / range;
  const closePos = (bar.close - bar.low) / range;
  const bodyRatio = bMed && bMed > 0 ? body / bMed : 0;
  return { flat: false, dir, bodyPct, closePos, bodyRatio, range, body };
}

function bodyLed(bar, bMed, side) {
  const s = candleStats(bar, bMed);
  if (s.flat) return false;
  if (side === 'bull') return s.dir === 'bull' && s.bodyPct >= CONST.BODY_LED_PCT && s.closePos >= 1 - CONST.OUTER_THIRD;
  if (side === 'bear') return s.dir === 'bear' && s.bodyPct >= CONST.BODY_LED_PCT && s.closePos <= CONST.OUTER_THIRD;
  return false;
}

function obviousCandle(bar, bMed, side) {
  if (!bodyLed(bar, bMed, side)) return false;
  const s = candleStats(bar, bMed);
  return s.bodyRatio >= CONST.KNIFE_RATIO;
}

function rawPivots(bars, k = CONST.PIVOT_K) {
  const out = [];
  const n = bars.length;
  for (let i = k; i <= n - 1 - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j < i; j++) {
      if (bars[i].high <= bars[j].high) isH = false;
      if (bars[i].low >= bars[j].low) isL = false;
    }
    for (let j = i + 1; j <= i + k; j++) {
      if (bars[i].high < bars[j].high) isH = false;
      if (bars[i].low > bars[j].low) isL = false;
    }
    if (isH && isL) {
      if (bars[i].close >= bars[i].open) {
        out.push({ type: 'L', price: bars[i].low, i, epoch: bars[i].epoch });
        out.push({ type: 'H', price: bars[i].high, i, epoch: bars[i].epoch });
      } else {
        out.push({ type: 'H', price: bars[i].high, i, epoch: bars[i].epoch });
        out.push({ type: 'L', price: bars[i].low, i, epoch: bars[i].epoch });
      }
    } else if (isH) {
      out.push({ type: 'H', price: bars[i].high, i, epoch: bars[i].epoch });
    } else if (isL) {
      out.push({ type: 'L', price: bars[i].low, i, epoch: bars[i].epoch });
    }
  }
  return out;
}

function buildSwings(pivots, tr) {
  const S = [];
  for (const p of pivots) {
    const a = avgRangeAt(tr, p.i);
    if (a == null) continue;
    const last = S[S.length - 1];
    if (!last) {
      S.push({ ...p, sealed: false });
      continue;
    }
    if (p.type === last.type) {
      const moreExt = p.type === 'H' ? p.price > last.price : p.price < last.price;
      if (moreExt) S[S.length - 1] = { ...p, sealed: false };
      continue;
    }
    if (Math.abs(p.price - last.price) >= CONST.SWING_MIN_RANGE * a) {
      last.sealed = true;
      S.push({ ...p, sealed: false });
    }
  }
  return S;
}

// Compare each swing with the previous swing of the same type. Swings are only
// ever used as price anchors for levels, stops and the trigger - direction is
// decided by the slope trend alone - so no structure is named here.
// rel is "first" (nothing to compare with), "eq" (within EQ_TOL of the
// reference), "higher" or "lower".
function classifySwings(S, tr) {
  for (let idx = 0; idx < S.length; idx++) {
    const s = S[idx];
    let prevIdx = -1;
    for (let j = idx - 1; j >= 0; j--) {
      if (S[j].type === s.type) { prevIdx = j; break; }
    }
    if (prevIdx < 0) {
      s.rel = 'first';
      continue;
    }
    // Contiguous equal-level chain extreme to prevent drift
    let ref = S[prevIdx].price;
    for (let j = prevIdx; j >= 0; j--) {
      if (S[j].type !== s.type) continue;
      ref = s.type === 'H' ? Math.max(ref, S[j].price) : Math.min(ref, S[j].price);
      if (S[j].rel !== 'eq') break;
    }
    const a = avgRangeAt(tr, s.i) || 0;
    const tol = CONST.EQ_TOL * a;
    const d = s.price - ref;
    s.rel = Math.abs(d) <= tol ? 'eq' : (d > 0 ? 'higher' : 'lower');
  }
  return S;
}

function levelStatus(level, afterIdx, side, bars, tr, spread) {
  let status = 'holding';
  let lost_at = null, lost_i = null;
  let reclaimed_at = null, reclaimed_i = null;
  let sweep_at = null;
  for (let j = afterIdx + 1; j < bars.length; j++) {
    const b = bufAt(tr, j, spread);
    if (side === 'S') {
      if (bars[j].close < level - b) {
        status = 'lost';
        lost_at = bars[j].epoch;
        lost_i = j;
      } else if (bars[j].low < level - b && bars[j].close >= level) {
        sweep_at = bars[j].epoch;
      }
      if (status === 'lost' && bars[j].close > level + b) {
        status = 'reclaimed';
        reclaimed_at = bars[j].epoch;
        reclaimed_i = j;
      }
    } else {
      if (bars[j].close > level + b) {
        status = 'lost';
        lost_at = bars[j].epoch;
        lost_i = j;
      } else if (bars[j].high > level + b && bars[j].close <= level) {
        sweep_at = bars[j].epoch;
      }
      if (status === 'lost' && bars[j].close < level - b) {
        status = 'reclaimed';
        reclaimed_at = bars[j].epoch;
        reclaimed_i = j;
      }
    }
  }
  return { status, lost_at, lost_i, reclaimed_at, reclaimed_i, sweep_at };
}

function analyzePanel(tf, closedBars, formingBar, livePrice, spread) {
  if (!closedBars || closedBars.length < 15) {
    return {
      tf, state: 'UNCLEAR', D: 'none', provisional: true, sequence: [],
      governing: {}, flags: { price_beyond_unclosed: false, sweep_at: null },
      avgRange: null, tr: [], swings: []
    };
  }
  const tr = computeTR(closedBars);
  const pivots = rawPivots(closedBars, CONST.PIVOT_K);
  const swings = classifySwings(buildSwings(pivots, tr), tr);
  const lastAvg = avgRangeAt(tr, closedBars.length - 1);

  const highs = swings.filter(s => s.type === 'H');
  const lows = swings.filter(s => s.type === 'L');
  const nonEqH = highs.filter(s => s.rel !== 'eq' && s.rel !== 'first');
  const nonEqL = lows.filter(s => s.rel !== 'eq' && s.rel !== 'first');

  let bias = 'RANGE';
  if (highs.length < CONST.MIN_SWINGS_PER_TYPE || lows.length < CONST.MIN_SWINGS_PER_TYPE || lastAvg == null) {
    bias = 'UNCLEAR';
  } else if (nonEqH.length && nonEqL.length) {
    const hRel = nonEqH[nonEqH.length - 1].rel;
    const lRel = nonEqL[nonEqL.length - 1].rel;
    if (hRel === 'higher' && lRel === 'higher') bias = 'UP';
    else if (hRel === 'lower' && lRel === 'lower') bias = 'DOWN';
  }

  let state = bias === 'UNCLEAR' ? 'UNCLEAR' : 'RANGE';
  let D = 'none';
  const governing = {};
  let sweep_at = null;
  let price_beyond_unclosed = false;
  const lastClosed = closedBars[closedBars.length - 1];
  const lastBuf = bufAt(tr, closedBars.length - 1, spread);
  const checkPrice = livePrice != null ? livePrice : (formingBar ? formingBar.close : lastClosed.close);

  if (bias === 'UP') {
    const hStar = [...swings].reverse().find(s => s.type === 'H' && s.rel === 'higher') || highs[highs.length - 1];
    const l0 = [...swings].reverse().find(s => s.type === 'L' && s.i < hStar.i);
    const l1 = [...swings].reverse().find(s => s.type === 'L' && s.i > hStar.i) || null;
    if (l0) {
      const st0 = levelStatus(l0.price, l0.i, 'S', closedBars, tr, spread);
      governing.H_star = hStar;
      governing.L0 = { ...l0, ...st0 };
      if (st0.sweep_at) sweep_at = st0.sweep_at;
      if (l1) {
        const st1 = levelStatus(l1.price, l1.i, 'S', closedBars, tr, spread);
        governing.L1 = { ...l1, ...st1 };
        if (st1.sweep_at) sweep_at = st1.sweep_at;
        const confirmedBelowL0 = lows.some(s => s.i > l0.i && s.price < l0.price - lastBuf);
        if (st0.status === 'lost' || confirmedBelowL0) {
          state = 'BROKEN_UP';
          D = 'none';
        } else if (st1.status === 'lost') {
          state = 'UP_WEAKENED';
          D = 'up';
          if (checkPrice < l0.price - lastBuf) price_beyond_unclosed = true;
        } else {
          state = 'UP_INTACT';
          D = 'up';
          if (checkPrice < l1.price - lastBuf) price_beyond_unclosed = true;
        }
      } else {
        const confirmedBelowL0 = lows.some(s => s.i > l0.i && s.price < l0.price - lastBuf);
        if (st0.status === 'lost' || confirmedBelowL0) {
          state = 'BROKEN_UP';
          D = 'none';
        } else {
          state = 'UP_INTACT';
          D = 'up';
          if (checkPrice < l0.price - lastBuf) price_beyond_unclosed = true;
        }
      }
    }
  } else if (bias === 'DOWN') {
    const lStar = [...swings].reverse().find(s => s.type === 'L' && s.rel === 'lower') || lows[lows.length - 1];
    const h0 = [...swings].reverse().find(s => s.type === 'H' && s.i < lStar.i);
    const h1 = [...swings].reverse().find(s => s.type === 'H' && s.i > lStar.i) || null;
    if (h0) {
      const st0 = levelStatus(h0.price, h0.i, 'R', closedBars, tr, spread);
      governing.L_star = lStar;
      governing.H0 = { ...h0, ...st0 };
      if (st0.sweep_at) sweep_at = st0.sweep_at;
      if (h1) {
        const st1 = levelStatus(h1.price, h1.i, 'R', closedBars, tr, spread);
        governing.H1 = { ...h1, ...st1 };
        if (st1.sweep_at) sweep_at = st1.sweep_at;
        const confirmedAboveH0 = highs.some(s => s.i > h0.i && s.price > h0.price + lastBuf);
        if (st0.status === 'lost' || confirmedAboveH0) {
          state = 'BROKEN_DOWN';
          D = 'none';
        } else if (st1.status === 'lost') {
          state = 'DOWN_WEAKENED';
          D = 'down';
          if (checkPrice > h0.price + lastBuf) price_beyond_unclosed = true;
        } else {
          state = 'DOWN_INTACT';
          D = 'down';
          if (checkPrice > h1.price + lastBuf) price_beyond_unclosed = true;
        }
      } else {
        const confirmedAboveH0 = highs.some(s => s.i > h0.i && s.price > h0.price + lastBuf);
        if (st0.status === 'lost' || confirmedAboveH0) {
          state = 'BROKEN_DOWN';
          D = 'none';
        } else {
          state = 'DOWN_INTACT';
          D = 'down';
          if (checkPrice > h0.price + lastBuf) price_beyond_unclosed = true;
        }
      }
    }
  }

  return {
    tf,
    state,
    D,
    provisional: swings.length > 0 && !swings[swings.length - 1].sealed,
    sequence: swings.slice(-6),
    governing,
    flags: { price_beyond_unclosed, sweep_at },
    avgRange: lastAvg,
    tr,
    swings,
    buf: lastBuf,
  };
}

function knifeGuardAt(closedBars, formingBar, tr, i, D, spread, allowProvisional = true) {
  if (D !== 'up' && D !== 'down') {
    return { active: false, reasons: [], lift_level: null, lift_dir: null, provisional: false };
  }
  const against = D === 'up' ? 'bear' : 'bull';
  const reasons = [];
  const lifts = [];
  const bMed = bodyMedAt(closedBars, i);
  const lastBar = closedBars[i];

  // A) last closed bar is a body-led close against D
  if (bodyLed(lastBar, bMed, against)) {
    reasons.push('last_bar');
    lifts.push(D === 'up' ? lastBar.high : lastBar.low);
  }

  // B) any bar in last KNIFE_LOOKBACK closed bars is obvious(...) against D
  const start = Math.max(0, i - CONST.KNIFE_LOOKBACK + 1);
  for (let j = i; j >= start; j--) {
    const bm = bodyMedAt(closedBars, j);
    if (obviousCandle(closedBars[j], bm, against)) {
      // contiguous run of against-direction closed bars containing j
      let rStart = j, rEnd = j;
      while (rStart > 0 && (D === 'up' ? closedBars[rStart - 1].close < closedBars[rStart - 1].open : closedBars[rStart - 1].close > closedBars[rStart - 1].open)) {
        rStart--;
      }
      while (rEnd < i && (D === 'up' ? closedBars[rEnd + 1].close < closedBars[rEnd + 1].open : closedBars[rEnd + 1].close > closedBars[rEnd + 1].open)) {
        rEnd++;
      }
      let runExtreme = D === 'up' ? -Infinity : Infinity;
      for (let k = rStart; k <= rEnd; k++) {
        runExtreme = D === 'up' ? Math.max(runExtreme, closedBars[k].high) : Math.min(runExtreme, closedBars[k].low);
      }
      // active unless a later closed bar after rEnd closed beyond runExtreme + buf
      let cleared = false;
      for (let k = rEnd + 1; k <= i; k++) {
        const b = bufAt(tr, k, spread);
        if (D === 'up' ? closedBars[k].close > runExtreme + b : closedBars[k].close < runExtreme - b) {
          cleared = true;
          break;
        }
      }
      if (!cleared) {
        if (!reasons.includes('obvious_counter')) reasons.push('obvious_counter');
        lifts.push(runExtreme);
      }
    }
  }

  // C) persistence: net close-to-close move over PERSIST_BARS against D >= PERSIST_RANGE * avgRange
  const a = avgRangeAt(tr, i);
  if (a != null && i >= CONST.PERSIST_BARS) {
    const net = closedBars[i].close - closedBars[i - CONST.PERSIST_BARS].close;
    const againstMove = D === 'up' ? -net : net;
    if (againstMove >= CONST.PERSIST_RANGE * a) {
      reasons.push('persistence');
      let ext = D === 'up' ? -Infinity : Infinity;
      for (let k = i - CONST.PERSIST_BARS + 1; k <= i; k++) {
        ext = D === 'up' ? Math.max(ext, closedBars[k].high) : Math.min(ext, closedBars[k].low);
      }
      lifts.push(ext);
    }
  }

  // D) provisional: forming bar is obvious(...) against D
  let onlyD = false;
  if (allowProvisional && formingBar) {
    const bmForm = bodyMedAt(closedBars, i + 1);
    if (obviousCandle(formingBar, bmForm, against)) {
      if (reasons.length === 0) onlyD = true;
      reasons.push('forming_counter_provisional');
    }
  }

  const lift_level = lifts.length
    ? (D === 'up' ? Math.max(...lifts) : Math.min(...lifts))
    : null;
  const lift_dir = lift_level != null ? (D === 'up' ? 'above' : 'below') : null;

  return {
    active: reasons.length > 0,
    reasons,
    lift_level,
    lift_dir,
    provisional: onlyD,
  };
}

function computeSlopeTrend(closedBars, lookback = 20) {
  if (!closedBars || closedBars.length < 5) return { D: 'none', label: 'FLAT', netAtr: 0, slope: 0, atr: 0 };
  const slice = closedBars.slice(-lookback);
  const n = slice.length;
  let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
  for (let i = 0; i < n; i++) {
    const y = Number(slice[i].close);
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  const slope = denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
  const tr = computeTR(slice);
  const avgTr = tr.reduce((a, b) => a + b, 0) / Math.max(1, tr.length);
  const netAtr = avgTr > 0 ? (slope * (n - 1)) / avgTr : 0;
  const extra = { netAtr: +netAtr.toFixed(2), slope: +slope.toFixed(4), atr: +avgTr.toFixed(4) };
  if (netAtr >= 1.0) return { D: 'up', label: 'UP', ...extra };
  if (netAtr <= -1.0) return { D: 'down', label: 'DOWN', ...extra };
  return { D: 'none', label: 'FLAT', ...extra };
}

// The panel plan must be derived from MODE_PLAN so it can never drift from the
// panels that are actually loaded and drawn. Keys are NUMERIC granularity
// because barsByTf is keyed by granularity (300 = M5), not by label.
function structurePlan(mode) {
  const ps = (MODE_PLAN[mode] || MODE_PLAN.intraday).panels;
  const pick = (role) => { const p = ps.find(x => x.role === role); return p ? p.tf : null; };
  const htf = pick('HTF');
  const ltf = pick('LTF');
  const timing = pick('TIMING');
  // The trigger fires on the timing panel when the mode has one (M5 for
  // intraday, M15 for position); scalping has no timing panel, so its LTF
  // panel (M1) carries the trigger.
  return { htf, ltf, timing: timing != null ? timing : ltf, levelTf: ltf };
}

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
    CONST, median, computeTR, avgRangeAt, bodyMedAt, bufAt,
    candleStats, bodyLed, obviousCandle, rawPivots, buildSwings, classifySwings,
    levelStatus, analyzePanel, knifeGuardAt, analyzeStructure,
    formatStructureBlock, formatFiveBarBlock,
  };
}

"use strict";
/* ============================================================
   Chart Agent v7 — dynamic multi-timeframe modes
   Three setup modes, each fixing a panel set:
     scalping  M15 context + M5 entry
     intraday  H1 bias    + M15 entry
     position  D1 trend   + H1 level + M15 timing
   The app renders every panel, stitches them into ONE image and
   sends that image with a prompt whose roles match the mode.
   ============================================================ */

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/* ================= MODE PLAN (the whole feature) ================= */
const TF_LABEL = { 60: "M1", 300: "M5", 900: "M15", 3600: "H1", 86400: "D1" };
