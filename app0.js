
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

function computeSlopeTrend(closedBars, lookback = 20, threshold = 1.0, r2Min = 0) {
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
  // R² = how well a straight line actually explains the closes. A steep slope
  // through a zig-zag is not a trend, and this is the test that says so.
  const meanY = sumY / n;
  let ssRes = 0, ssTot = 0;
  for (let i = 0; i < n; i++) {
    const y = Number(slice[i].close);
    const pred = meanY + slope * (i - sumX / n);
    ssRes += (y - pred) * (y - pred);
    ssTot += (y - meanY) * (y - meanY);
  }
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  const extra = { netAtr: +netAtr.toFixed(2), slope: +slope.toFixed(4), atr: +avgTr.toFixed(4), r2: +r2.toFixed(2) };
  if (netAtr >= threshold && r2 >= r2Min) return { D: 'up', label: 'UP', ...extra };
  if (netAtr <= -threshold && r2 >= r2Min) return { D: 'down', label: 'DOWN', ...extra };
  return { D: 'none', label: 'FLAT', ...extra };
}

// Displacement across the latest FIVE closed candles on each timeframe.
//
// WHY NOT THREE: a three-bar window compares two closes, so one pullback candle
// was enough to flip the label. On a pair that had plainly resumed its trend
// (USDJPY was the reported case) the app then printed "M5 displacement against
// the slope" and the model dutifully returned NO TRADE, contradicting the
// 20-bar slope it had just been told to trust.
//
// What changed:
//   - five closed bars on BOTH the HTF (M5) and LTF (M1), same window both sides
//   - the net move is divided by ATR(14) of the same timeframe, so a 0.1-pip
//     drift no longer counts as full displacement; only |net| >= 0.25 ATR is a
//     real directional reading, anything smaller is 'flat' and cannot veto
//   - the count of closes that actually progressed is reported (4/5 up) so the
//     evidence is visible instead of a black-box label
const DISPLACEMENT_BARS = 5;
const DISPLACEMENT_ATR_MIN = 0.25;

function atrOf(bars, period = 14) {
  if (!Array.isArray(bars) || bars.length < 2) return 0;
  const slice = bars.slice(-Math.max(2, period));
  const tr = computeTR(slice);
  const sum = tr.reduce((a, b) => a + b, 0);
  return tr.length ? sum / tr.length : 0;
}
function computeFiveBarDisplacement(closedBars, atrRef) {
  const empty = {
    available: false, bars: [], from: null, to: null, net: null, netAtr: null,
    direction: 'unknown', countUp: 0, countDown: 0, of: 0, closes: []
  };
  if (!Array.isArray(closedBars) || closedBars.length < DISPLACEMENT_BARS) return empty;
  const bars = closedBars.slice(-DISPLACEMENT_BARS);
  const closes = bars.map(b => Number(b.close));
  if (!closes.every(Number.isFinite)) return empty;
  const from = closes[0];
  const to = closes[closes.length - 1];
  const net = to - from;
  const atr = Number(atrRef) > 0 ? Number(atrRef) : atrOf(closedBars);
  const netAtr = atr > 0 ? net / atr : null;
  let direction = 'flat';
  if (netAtr !== null && netAtr >= DISPLACEMENT_ATR_MIN) direction = 'up';
  else if (netAtr !== null && netAtr <= -DISPLACEMENT_ATR_MIN) direction = 'down';
  let countUp = 0, countDown = 0;
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > closes[i - 1]) countUp++;
    else if (closes[i] < closes[i - 1]) countDown++;
  }
  return {
    available: true, bars, from, to, net, netAtr, direction,
    countUp, countDown, of: closes.length - 1, closes
  };
}
// Kept so older call sites and the exported debug surface keep working.
function computeThreeBarDisplacement(closedBars) {
  return computeFiveBarDisplacement(closedBars);
}
// aligned / against / flat, judged against the slope direction
function displacementAlignment(data, slopeDir) {
  if (!data || !data.available) return 'unavailable';
  if (slopeDir !== 'up' && slopeDir !== 'down') return 'no directional slope';
  if (data.direction === slopeDir) return 'aligned';
  if (data.direction === 'flat') return 'flat';
  return 'against';
}
function displacementDirectionLabel(data) {
  if (!data || !data.available) return 'unavailable';
  if (data.direction === 'up') return 'up';
  if (data.direction === 'down') return 'down';
  return 'flat (inside the noise band)';
}
// The scalping gate, in one place so the prompt, the pre-check panel and the
// report can never describe it differently.
function scalpingGate(closedM5, closedM1, slope) {
  const atr5 = atrOf(closedM5);
  const atr1 = atrOf(closedM1);
  const htf = computeFiveBarDisplacement(closedM5, atr5);
  const ltf = computeFiveBarDisplacement(closedM1, atr1);
  const htfAl = displacementAlignment(htf, slope.D);
  const ltfAl = displacementAlignment(ltf, slope.D);
  let verdict = 'NO TRADE';
  let reason = '';
  if (slope.D !== 'up' && slope.D !== 'down') {
    const why = (Number(slope.r2) || 0) < SLOPE_R2_MIN
      ? 'the H1 trend is poorly fitted (R² ' + Number(slope.r2 || 0).toFixed(2) + ' < ' + SLOPE_R2_MIN + ')'
      : 'the H1 slope is inside the noise band (' + fmtSigned(slope.netAtr) + ' ATR)';
    reason = 'H1 is RANGE — ' + why + ', so there is no direction to trade.';
  } else if (!htf.available || !ltf.available) {
    reason = 'Not enough closed candles yet to read displacement.';
  } else if (htfAl === 'against') {
    reason = 'M5 5-bar displacement is against the H1 direction (' + fmtSigned(htf.netAtr) + ' ATR).';
  } else if (htfAl === 'flat') {
    reason = 'M5 5-bar displacement is inside the noise band (' + fmtSigned(htf.netAtr) + ' ATR) — no momentum to trade yet.';
  } else if (ltfAl === 'against') {
    reason = 'M1 5-bar displacement is against the H1 direction (' + fmtSigned(ltf.netAtr) + ' ATR of M1 range). The M1 panel is the fastest timeframe, so this is often a short-term pullback — the M5 panel is the one that confirms continuation.';
  } else {
    verdict = slope.D === 'up' ? 'LONG' : 'SHORT';
    const bits = [];
    bits.push('M5 ' + (htfAl === 'aligned' ? 'aligned' : 'flat') + ' (' + fmtSigned(htf.netAtr) + ' ATR, ' + htf.countUp + '/' + htf.of + ' up)');
    bits.push('M1 ' + (ltfAl === 'aligned' ? 'aligned' : 'flat') + ' (' + fmtSigned(ltf.netAtr) + ' ATR, ' + ltf.countUp + '/' + ltf.of + ' up)');
    if (ltfAl === 'flat') bits.push('M1 timing neutral');
    reason = 'All gates clear — ' + bits.join(', ') + '.';
  }
  return { verdict, reason, htf, ltf, htfAl, ltfAl, atr5, atr1 };
}
function fmtSigned(n) {
  if (n === null || n === undefined || !isFinite(Number(n))) return 'n/a';
  const v = Number(n);
  return (v > 0 ? '+' : '') + v.toFixed(2);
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

