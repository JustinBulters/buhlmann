// Bühlmann ZHL-16 with gradient factors, nitrogen only.
// Pure calculations: no DOM, no text, no rounding for display.
// Pressures are absolute and in bar, depths in metres, times in minutes.

const HALF_TIMES = [5, 8, 12.5, 18.5, 27, 38.3, 54.3, 77, 109, 146, 187, 239, 305, 390, 498, 635];
const B = [0.5578, 0.6514, 0.7222, 0.7825, 0.8126, 0.8434, 0.8693, 0.8910,
  0.9092, 0.9222, 0.9319, 0.9403, 0.9477, 0.9544, 0.9602, 0.9653];
const A_16C = [1.1696, 1.0000, 0.8618, 0.7562, 0.6200, 0.5043, 0.4410, 0.4000,
  0.3750, 0.3500, 0.3295, 0.3065, 0.2835, 0.2610, 0.2480, 0.2327];
// ZHL-16B is only here to check the engine against published 16B dives.
const A_16B = [1.1696, 1.0000, 0.8618, 0.7562, 0.6667, 0.5600, 0.4947, 0.4500,
  0.4187, 0.3798, 0.3497, 0.3223, 0.2850, 0.2737, 0.2523, 0.2327];

const build = (a) => HALF_TIMES.map((halfTime, i) => ({
  number: i + 1, halfTime, k: Math.LN2 / halfTime, a: a[i], b: B[i],
}));

export const ZHL16C = build(A_16C);
export const ZHL16B = build(A_16B);

export const WATER_VAPOUR = 0.0627;
export const AIR_N2 = 0.7902;
const STOP_STEP = 3;
const MAX_STOP = 600; // a stop this long means the dive cannot be finished this way
const EPS = 1e-9;

// NOAA single-exposure limits: [ppO2 in bar, minutes]. The table stops at 1.6 bar.
const CNS_LIMITS = [[0.6, 720], [0.7, 570], [0.8, 450], [0.9, 360], [1.0, 300], [1.1, 240],
  [1.2, 210], [1.3, 180], [1.4, 150], [1.5, 120], [1.6, 45]];
export const PPO2_WORK = 1.4;
export const PPO2_MAX = 1.6;

/** Share of the CNS limit used per minute at this ppO2. Above 1.6 bar it stays at the 1.6 rate. */
export function cnsPerMinute(ppO2) {
  if (ppO2 <= 0.5) return 0;
  const p = Math.min(Math.max(ppO2, 0.6), PPO2_MAX);
  const i = Math.max(1, CNS_LIMITS.findIndex(([x]) => p <= x + EPS));
  const [[x0, m0], [x1, m1]] = [CNS_LIMITS[i - 1], CNS_LIMITS[i]];
  return 1 / (m0 + ((m1 - m0) * (p - x0)) / (x1 - x0));
}

export const DEFAULTS = {
  depth: 30, bottomTime: 25, gfLow: 0.5, gfHigh: 0.8, o2: 0.21,
  descentRate: 20, ascentRate: 9, slowFromHalf: false, lastStop: 3, skipStops: false,
  surfacePressure: 1.01325, barPerMetre: 0.1, surfaceMinutes: 5, model: ZHL16C,
};

/** Highest pressure a compartment may hold at this ambient pressure (gf 1 = the M-value). */
export const limitAt = (c, ambient, gf = 1) => ambient + gf * (ambient / c.b + c.a - ambient);

/** Lowest ambient pressure this compartment tolerates with a fixed gradient factor. */
export const ceilingOf = (c, pressure, gf) => (pressure - c.a * gf) / (gf / c.b + 1 - gf);

/** Share of the tolerated overpressure in use: 0 = ambient pressure, 1 = the M-value. */
export const shareOf = (c, pressure, ambient) =>
  (pressure - ambient) / (limitAt(c, ambient) - ambient);

/** Schreiner equation: tissue pressures after a stretch with a constant pressure change. */
export function load(model, tissues, ambient, barPerMinute, minutes, fN2) {
  const alveolar = fN2 * (ambient - WATER_VAPOUR);
  const rate = fN2 * barPerMinute;
  return tissues.map((p, i) => {
    const { k } = model[i];
    return alveolar + rate * (minutes - 1 / k) - (alveolar - p - rate / k) * Math.exp(-k * minutes);
  });
}

export function planDive(options = {}) {
  const o = { ...DEFAULTS, ...options };
  const { model, surfacePressure, barPerMetre } = o;
  const fN2 = 1 - o.o2;
  // A dive is a list of levels: stay at this depth until this minute. The sliders give one level.
  const drawn = o.levels?.length ? o.levels : [{ depth: o.depth, until: o.bottomTime }];
  const deepest = Math.max(...drawn.map((l) => l.depth));
  const ambientAt = (depth) => surfacePressure + depth * barPerMetre;

  const move = (tissues, from, to, rate) => {
    const minutes = Math.abs(to - from) / rate;
    const perMinute = Math.sign(to - from) * rate * barPerMetre;
    return { minutes, tissues: load(model, tissues, ambientAt(from), perMinute, minutes, fN2) };
  };
  const within = (tissues, depth, gf) =>
    tissues.every((p, i) => p <= limitAt(model[i], ambientAt(depth), gf) + EPS);

  // Going up, split where the optional slow ascent begins.
  const legsUp = (from, to) => {
    const half = deepest / 2;
    if (!o.slowFromHalf || to >= half) return [[from, to, o.ascentRate]];
    const slow = Math.min(3, o.ascentRate);
    return from <= half ? [[from, to, slow]] : [[from, half, o.ascentRate], [half, to, slow]];
  };
  const ascend = (tissues, from, to) =>
    legsUp(from, to).reduce((t, [a, b, r]) => move(t, a, b, r).tissues, tissues);

  const nextStop = (depth) =>
    depth <= o.lastStop + EPS ? 0 : Math.max(o.lastStop, (Math.ceil(depth / STOP_STEP - EPS) - 1) * STOP_STEP);

  // GF-High decides whether you can go straight to the surface.
  const canSurface = (tissues, from) => {
    let depth = from;
    let t = tissues;
    while (depth > 0) {
      const next = Math.max(0, (Math.ceil(depth / STOP_STEP - EPS) - 1) * STOP_STEP);
      t = ascend(t, depth, next);
      if (!within(t, next, o.gfHigh)) return false;
      depth = next;
    }
    return true;
  };

  /** GF-Low at the first stop and deeper, then a straight line to GF-High at the surface. */
  const gradient = (anchor, depth) =>
    depth >= anchor ? o.gfLow : o.gfHigh + (o.gfLow - o.gfHigh) * (depth / anchor);

  /** The first stop on the way up from here, or 0 when the diver can go straight to the surface. */
  const firstStopFrom = (tissues, from, anchor) => {
    if (canSurface(tissues, from)) return 0;
    // Already on the stops: go on to the next one, by the same rule as the calculated stops below.
    if (from <= anchor + EPS) {
      const next = nextStop(from);
      return next && within(tissues, next, gradient(anchor, next)) ? next : from;
    }
    let depth = from;
    let t = tissues;
    for (;;) {
      const next = nextStop(depth);
      if (next === 0) return depth;
      t = ascend(t, depth, next);
      if (!within(t, next, gradient(anchor, next))) return depth;
      depth = next;
    }
  };

  // Timeline: every stretch remembers its starting tissues, so any minute can be looked up exactly.
  // `anchor` is the stop where GF-Low belongs in that stretch and `held` the one that already
  // counted before it. `needs` tells whether the stretch leads to stops.
  const segments = [];
  let clock = 0;
  let tissues = model.map(() => AIR_N2 * (surfacePressure - WATER_VAPOUR));
  const add = (kind, from, to, minutes, rule, gasN2 = fN2) => {
    if (minutes <= EPS) return;
    const perMinute = ((to - from) * barPerMetre) / minutes;
    segments.push({ kind, from, to, start: clock, minutes, perMinute, fN2: gasN2, tissues, ...rule });
    tissues = load(model, tissues, ambientAt(from), perMinute, minutes, gasN2);
    clock += minutes;
  };
  const addUp = (from, to, rule) =>
    legsUp(from, to).forEach(([a, b, r]) => add('ascent', a, b, Math.abs(a - b) / r, rule));

  // The levels. Once the diver comes up to a stop the model wants, the gradient hangs on that stop
  // for the rest of the dive, whether the diver drew it or the calculation adds it.
  const levels = [];
  let depth = 0;
  let anchor = 0;
  let arrived;
  for (const level of drawn) {
    if (level.depth < depth) {
      const stop = firstStopFrom(tissues, depth, anchor);
      const reached = Math.max(anchor, stop);
      addUp(depth, level.depth, { anchor: stop && reached, held: anchor, needs: stop > 0 });
      if (level.depth <= stop + EPS) anchor = reached;
    }
    const from = segments.length;
    add('descent', depth, level.depth, (level.depth - depth) / o.descentRate);
    depth = level.depth;
    arrived = { clock, tissues };
    // Too little time to get there: the level ends at the first whole minute after arriving.
    const until = Math.max(level.until, Math.ceil(clock - EPS));
    add('bottom', depth, depth, until - clock);
    const needs = !canSurface(arrived.tissues, depth) || !canSurface(tissues, depth);
    for (const s of segments.slice(from)) Object.assign(s, { anchor, held: anchor, needs });
    levels.push({ depth, until, arrive: arrived.clock });
  }
  const leaveBottom = clock;

  // The stops this dive still needs after the last level, also when the diver skips them.
  const stops = [];
  const held = anchor;
  const firstStop = firstStopFrom(tissues, depth, anchor);
  if (firstStop) {
    anchor = Math.max(anchor, firstStop);
    let t = ascend(tissues, depth, firstStop);
    for (let at = firstStop; at > 0;) {
      const next = nextStop(at);
      const gf = gradient(anchor, next);
      let minutes = 0;
      // Leave as soon as the ceiling has reached the next stop. The little nitrogen lost
      // on the way up does not count, which is also how DecoTengu decides.
      do {
        minutes += 1;
        t = load(model, t, ambientAt(at), 0, 1, fN2);
      } while (minutes < MAX_STOP && !within(t, next, gf));
      stops.push({ depth: at, minutes });
      t = ascend(t, at, next);
      at = next;
    }
  }
  const rule = { anchor: firstStop && anchor, held, needs: firstStop > 0 };
  if (!o.skipStops) {
    for (const stop of stops) {
      if (stop.depth < depth) addUp(depth, stop.depth, rule);
      add('stop', stop.depth, stop.depth, stop.minutes, rule);
      depth = stop.depth;
    }
  }
  addUp(depth, 0, rule);
  const runtime = clock;
  const atSurface = tissues;
  add('surface', 0, 0, o.surfaceMinutes, rule, AIR_N2);
  // On the way to a stop the charts already show the gradient that will hang on it.
  segments.reduceRight((coming, s) => { s.coming = s.anchor || coming; return s.coming; }, 0);

  const at = (time) => {
    const t = Math.min(Math.max(time, 0), clock);
    const s = segments.find((x) => t <= x.start + x.minutes + EPS) ?? segments.at(-1);
    const into = Math.min(t - s.start, s.minutes);
    const here = s.from + ((s.to - s.from) * into) / s.minutes;
    const now = load(model, s.tissues, ambientAt(s.from), s.perMinute, into, s.fN2);
    const ambient = ambientAt(here);
    // GF-Low holds until the first stop. Without stops GF-High counts all the way.
    const hung = s.anchor > 0 && here <= s.anchor + EPS;
    const before = s.needs ? o.gfLow : o.gfHigh;
    const gf = hung ? gradient(s.anchor, here) : before;
    const shares = now.map((p, i) => shareOf(model[i], p, ambient));
    return {
      time: t, kind: s.kind, depth: here, ambient, gf, tissues: now, shares,
      // Where GF-Low sits at this moment. 0 = nowhere: the same factor at every depth.
      lowAt: hung ? s.anchor : s.needs && Math.min(s.coming, here), needs: hung || s.needs,
      inspired: s.fN2 * (ambient - WATER_VAPOUR),
      // 1 = taking on nitrogen, -1 = giving it off, 0 = in balance
      flow: now.map((p) => { const d = s.fN2 * (ambient - WATER_VAPOUR) - p; return Math.abs(d) < 0.002 ? 0 : Math.sign(d); }),
      leader: leaderOf(now, gf),
      ceiling: ceilingDepth(now, here, s.anchor, (d) => gradient(hung ? s.anchor : s.held, d)),
    };
  };

  function leaderOf(now, gf) {
    let best = 0;
    now.forEach((p, i) => {
      if (ceilingOf(model[i], p, gf) > ceilingOf(model[best], now[best], gf)) best = i;
    });
    return best;
  }

  /** Shallowest depth where every compartment stays within the gradient factor for that depth. */
  function ceilingDepth(now, from, stop, gfWithStops) {
    if (within(now, 0, o.gfHigh)) return 0;
    // As long as the diver can go straight to the surface, only GF-High counts.
    const gfFor = from > EPS && canSurface(now, from) ? () => o.gfHigh : gfWithStops;
    const deepest = Math.max(from, stop) + 6;
    let low = 0;
    let high = deepest;
    for (let d = 0.5; d <= deepest; d += 0.5) {
      if (within(now, d, gfFor(d))) { high = d; low = d - 0.5; break; }
    }
    for (let i = 0; i < 12; i += 1) {
      const mid = (low + high) / 2;
      if (within(now, mid, gfFor(mid))) high = mid; else low = mid;
    }
    return high;
  }

  /** Last whole minute the diver can leave the last level without stops, or null when it is over `max`. */
  function noStopLimit(max = 300) {
    const at = ambientAt(levels.at(-1).depth);
    let minute = Math.ceil(arrived.clock - EPS);
    let t = load(model, arrived.tissues, at, 0, minute - arrived.clock, fN2);
    if (!canSurface(t, levels.at(-1).depth)) return 0;
    while (minute < max) {
      t = load(model, t, at, 0, 1, fN2);
      if (!canSurface(t, levels.at(-1).depth)) return minute;
      minute += 1;
    }
    return null;
  }

  // Levels the diver can only reach by going above the ceiling.
  const above = levels.filter((l, i) => i && l.depth < levels[i - 1].depth)
    .map((l) => ({ time: l.arrive, depth: l.depth, ceiling: at(l.arrive).ceiling }))
    .filter((l) => l.ceiling > l.depth + 0.05);

  // Oxygen: the clock runs over the whole dive, in short steps because ppO2 changes with depth.
  let cns = 0;
  for (const seg of segments) {
    if (seg.kind === 'surface') continue;
    const n = seg.from === seg.to ? 1 : Math.ceil(seg.minutes * 4);
    for (let i = 0; i < n; i += 1) {
      const mid = seg.from + ((seg.to - seg.from) * (i + 0.5)) / n;
      cns += cnsPerMinute(o.o2 * ambientAt(mid)) * (seg.minutes / n);
    }
  }

  return {
    cns, maxPpO2: o.o2 * ambientAt(deepest), levels, deepest, above,
    options: o, model, fN2, segments, stops, firstStop, leaveBottom, runtime,
    end: clock, atSurface, ambientAt, at,
    unfinished: stops.some((s) => s.minutes >= MAX_STOP),
    stopMinutes: stops.reduce((sum, s) => sum + s.minutes, 0),
    noStopLimit: noStopLimit(),
    surfacing: atSurface.map((p, i) => shareOf(model[i], p, surfacePressure)),
  };
}
