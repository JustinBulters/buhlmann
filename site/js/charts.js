// Draws the four charts as SVG. Each function gets a plan, the current moment and the texts.
import { WATER_VAPOUR, limitAt } from './engine.js';

const SKY = 34;
const r1 = (n) => Math.round(n * 10) / 10;
const path = (pts) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${r1(x)} ${r1(y)}`).join('');
const line = (x1, y1, x2, y2, attrs) => `<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" ${attrs}/>`;
const text = (x, y, s, attrs = '') => `<text x="${r1(x)}" y="${r1(y)}" ${attrs}>${s}</text>`;
const tone = (i) => `color-mix(in oklab, var(--n-slow) ${Math.round((i / 15) * 100)}%, var(--n-fast))`;

const HATCH = (id, color, gap = 7) =>
  `<pattern id="${id}" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="${gap}" stroke="${color}" stroke-width="1.6"/></pattern>`;

function ticks(max, want) {
  const raw = max / want;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * base).find((s) => s >= raw);
  const out = [];
  for (let v = 0; v <= max + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

function frame(svg, label) {
  const width = svg.clientWidth;
  const height = svg.clientHeight - parseFloat(getComputedStyle(svg).paddingTop || 0);
  if (!width) return { width, height };
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('aria-label', label);
  return { width, height };
}

/** Samples the whole dive once, so moving through time only redraws. */
export function sample(plan) {
  const step = plan.end / 260;
  const out = [plan.at(0)];
  for (const s of plan.segments) {
    const n = Math.max(1, Math.ceil(s.minutes / step));
    for (let i = 1; i <= n; i += 1) out.push(plan.at(s.start + (s.minutes * i) / n));
  }
  return out;
}

export function drawProfile(svg, { plan, samples, pinned, now, t, num, gutter, drawing }) {
  const { width, height } = frame(svg, t.profile);
  if (!width) return null;
  const left = gutter + 30;
  const right = width - 18;
  const bottom = height - 10;
  const deepest = Math.max(plan.deepest, pinned?.deepest ?? 0);
  // While drawing there is spare room around the dive, so there is always somewhere to click.
  const maxDepth = drawing ? drawing.room.depth : Math.max(30, deepest * 1.16);
  const maxTime = drawing ? drawing.room.time : Math.max(plan.end, pinned?.end ?? 0);
  const x = (time) => left + (time / maxTime) * (right - left);
  const y = (depth) => SKY + (depth / maxDepth) * (bottom - SKY);

  // The water darkens with real depth, so 30 m has the same colour on every dive.
  let s = `<defs>${HATCH('nogo', 'color-mix(in srgb, var(--gf) 45%, transparent)')}<linearGradient id="water" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${SKY}" y2="${y(60)}"><stop offset="0" stop-color="var(--w-top)"/><stop offset="1" stop-color="var(--w-deep)"/></linearGradient></defs>`;
  s += `<rect x="0" y="${SKY}" width="${width}" height="${height - SKY}" fill="url(#water)"/>`;

  for (const d of ticks(maxDepth, 7)) {
    if (d) s += line(left, y(d), width, y(d), 'stroke="var(--grid)"');
    s += text(left - 8, y(d) + (d ? 4 : 14), d ? num(d) : `0 ${t.m}`, 'text-anchor="end" class="quiet"');
  }
  const timeTicks = ticks(maxTime, width < 500 ? 4 : 8);
  timeTicks.forEach((m, i) => {
    if (x(m) > right - 8) return;
    s += line(x(m), SKY - 6, x(m), SKY, 'stroke="var(--soft)"');
    s += text(x(m), SKY - 12, i ? num(m) : `0 ${t.min}`, `text-anchor="${i ? 'middle' : 'start'}" class="sky"`);
  });

  // Everything shallower than the ceiling is off limits.
  const roof = samples.map((p) => [x(p.time), y(p.ceiling)]);
  if (samples.some((p) => p.ceiling > 0.05)) {
    const area = `${path([[x(0), SKY], ...roof, [x(plan.end), SKY]])}Z`;
    s += `<path d="${area}" fill="color-mix(in srgb, var(--gf) 10%, transparent)"/><path d="${area}" fill="url(#nogo)"/>`;
    s += `<path d="${path(roof)}" fill="none" stroke="var(--gf)" stroke-width="1.5"/>`;
    // The words go inside the forbidden area, where the dive line never comes.
    const roomy = samples.filter((p) => y(p.ceiling) - SKY > 26).map((p) => x(p.time));
    if (roomy.at(-1) - roomy[0] > t.ceiling.length * 7 && !plan.options.skipStops) {
      s += text((roomy[0] + roomy.at(-1)) / 2, SKY + 17, t.ceiling, 'text-anchor="middle" class="halo" style="font-weight:600;stroke:var(--w-top)"');
    }
  }

  if (pinned) {
    s += `<path d="${path(profilePoints(pinned, x, y))}" fill="none" stroke="var(--c-soft)" stroke-width="2" stroke-dasharray="6 5"/>`;
  }
  const stroke = (pts, color, w) => `<path d="${path(pts)}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"/>`;
  const points = profilePoints(plan, x, y);
  if (drawing) {
    // Thick is what the diver drew, thin is the way up that follows from it.
    const mine = plan.segments.filter((q) => q.start < plan.leaveBottom - 1e-6).length;
    s += stroke(points.slice(mine), 'var(--c-ink)', 2) + stroke(points.slice(0, mine + 1), 'var(--c-ink)', 4.5);
    let run = [];
    for (const p of samples) {
      const wrong = p.time <= plan.leaveBottom + 1e-6 && p.depth < p.ceiling - 0.05;
      if (wrong) run.push([x(p.time), y(p.depth)]);
      if ((!wrong || p === samples.at(-1)) && run.length) { s += stroke(run, 'var(--mval)', 4.5); run = []; }
    }
  } else s += stroke(points, 'var(--c-ink)', 3);

  // Where the no-stop limit falls on the bottom.
  const limit = plan.noStopLimit;
  if (limit && limit < plan.leaveBottom) {
    const floor = y(plan.levels.at(-1).depth);
    s += line(x(limit), floor - 9, x(limit), floor + 9, 'stroke="var(--c-ink)" stroke-width="2"');
    const roomy = x(limit) > left + 70;
    s += text(x(limit), floor + 24, t.ndlMark(num(limit)), `text-anchor="${roomy ? 'middle' : 'start'}"`);
  }

  const cx = x(now.time);
  const cy = y(now.depth);
  s += line(cx, SKY, cx, bottom, 'stroke="var(--lead)" stroke-width="1.5"');

  // Name the stops where the step is wide enough to carry the words.
  for (const seg of plan.segments.filter((q) => q.kind === 'stop')) {
    const wide = x(seg.start + seg.minutes) - x(seg.start);
    const label = `${num(seg.from)} ${t.m}, ${num(seg.minutes)} ${t.min}`;
    const mid = x(seg.start + seg.minutes / 2);
    if (wide > 64) s += text(mid, y(seg.from) + 18, label, 'text-anchor="middle" class="halo" style="stroke:var(--w-top)"');
    else if (wide > 22) s += text(mid, y(seg.from) + 17, wide > 40 ? `${num(seg.minutes)} ${t.min}` : num(seg.minutes), 'text-anchor="middle" class="halo" style="stroke:var(--w-top)"');
  }

  const dot = `<circle cx="${r1(cx)}" cy="${r1(cy)}" r="8" fill="var(--lead)" stroke="var(--chart)" stroke-width="2.5"/>`;
  s += drawing ? handles(dot) : dot;
  svg.innerHTML = s;
  return { left, right, top: SKY, bottom, maxTime, maxDepth };

  /** Both corners of every level can be dragged. The clear circles only set the cursor. */
  function handles(diver) {
    const spot = (time, depth) => `${num(depth, 0)} ${t.m}, ${num(time, 0)} ${t.min}`;
    const label = (px, py, words) => {
      // Beside the point, clear of the time line and the way up.
      const flip = px + 24 + words.length * 7 > width;
      return text(px + (flip ? -14 : 14), py + 22, words, `text-anchor="${flip ? 'end' : 'start'}" class="halo" style="font-weight:700;stroke:var(--w-top)"`);
    };
    let out = '';
    if (drawing.ghost) {
      const { time, depth } = drawing.ghost;
      out += line(x(time), SKY, x(time), y(depth), 'stroke="var(--c-soft)" stroke-dasharray="3 4"') + line(left, y(depth), x(time), y(depth), 'stroke="var(--c-soft)" stroke-dasharray="3 4"');
      out += `<circle cx="${r1(x(time))}" cy="${r1(y(depth))}" r="7" fill="none" stroke="var(--c-ink)" stroke-width="2" stroke-dasharray="3 3"/>${label(x(time), y(depth), spot(time, depth))}`;
    }
    plan.levels.forEach((l) => {
      out += `<circle cx="${r1(x(l.arrive))}" cy="${r1(y(l.depth))}" r="5.5" fill="var(--c-ink)" stroke="var(--chart)" stroke-width="1.5"/>`;
      out += `<circle cx="${r1(x(l.until))}" cy="${r1(y(l.depth))}" r="7" fill="var(--chart)" stroke="var(--c-ink)" stroke-width="3"/>`;
    });
    out += diver;
    const { active, ghost } = drawing;
    if (active && !ghost) {
      const l = plan.levels[active.i];
      out += label(x(l[active.corner]), y(l.depth), spot(l[active.corner], l.depth));
    }
    for (const l of plan.levels) for (const time of [l.arrive, l.until]) {
      out += `<circle class="grab" cx="${r1(x(time))}" cy="${r1(y(l.depth))}" r="22" fill="transparent"/>`;
    }
    return out;
  }
}

function profilePoints(plan, x, y) {
  return [[x(0), y(0)], ...plan.segments.map((q) => [x(q.start + q.minutes), y(q.to)])];
}

// Every row has its own scale, so the lines stay put and only the bars move. Left of the water
// pressure line a bar shows its share of that pressure, right of it its share of the overpressure
// the model tolerates (0% = ambient pressure, 100% = M-value). That second share is what a GF limits.
export function drawCompartments(svg, { plan, now, t, num, chosen }) {
  const { width, height } = frame(svg, t.compartments);
  if (!width) return;
  const narrow = width < 460;
  const left = narrow ? 70 : 84;
  const right = width - (narrow ? 14 : 24);
  const top = SKY + 24;
  const base = height - 42;
  const zero = left + (right - left) * 0.42;
  const full = left + (right - left) * 0.88;
  const over = (share) => Math.min(right, zero + share * (full - zero));
  const under = (p) => left + (p / now.ambient) * (zero - left);
  const band = (base - top) / 16;
  const bar = Math.min(16, band * 0.66);
  const own = over(now.gf);

  let s = `<defs>${HATCH('margin', 'color-mix(in srgb, var(--mval) 38%, transparent)', 6)}</defs>`;
  s += text(narrow ? 16 : 18, SKY - 12, narrow ? `${num(now.depth, 1, 1)} ${t.m}, ${num(now.time, 0)} ${t.min}` : `${t.compartments}, ${num(now.depth, 1, 1)} ${t.m}`, 'class="sky" style="font-weight:600"');

  // The room above ambient pressure: up to your limit, up to the M-value, past the M-value.
  const zone = (from, to, fill) => (to > from + 0.5 ? `<rect x="${r1(from)}" y="${top}" width="${r1(to - from)}" height="${r1(base - top)}" fill="${fill}"/>` : '');
  s += zone(zero, own, 'color-mix(in srgb, var(--gf) 18%, transparent)');
  s += zone(own, full, 'url(#margin)');
  s += zone(full, right, 'color-mix(in srgb, var(--mval) 24%, transparent)');

  // Fast compartments on top. The caption runs along the side.
  const side = (y, anchor, words) => `<text transform="translate(18 ${r1(y)}) rotate(-90)" text-anchor="${anchor}" class="quiet">${words}</text>`;
  s += side(top, 'end', t.fast) + side(base, 'start', t.slow);
  if (base - top > 270) s += side((top + base) / 2, 'middle', t.axisHalfTimes);
  s += text(left - 20, top - 8, t.min, 'text-anchor="end" class="quiet"');

  s += text(left, base + 16, '0', 'text-anchor="middle" class="quiet"');
  for (const share of [0, 0.5, 1]) s += text(over(share), base + 16, `${num(share * 100)}%`, 'text-anchor="middle" class="quiet"');
  s += text((left + zero) / 2, base + 33, t.axisBelow, 'text-anchor="middle" class="quiet"');
  s += text((zero + right) / 2, base + 33, t.axisAbove, 'text-anchor="middle" class="quiet"');

  plan.model.forEach((c, i) => {
    const mid = top + band * (i + 0.5);
    const share = now.shares[i];
    const end = share > 0 ? over(share) : under(now.tissues[i]);
    const leads = i === now.leader && now.active;
    s += `<g data-c="${i}" data-tip="${i}" style="cursor:pointer"><rect x="0" y="${r1(mid - band / 2)}" width="${width}" height="${r1(band)}" fill="${chosen === i ? 'color-mix(in srgb, var(--c-ink) 12%, transparent)' : 'transparent'}"/>`;
    const w = Math.max(2, end - left);
    const r = Math.min(4, bar / 2, w);
    s += `<path d="M${left} ${r1(mid - bar / 2)}h${r1(w - r)}q${r} 0 ${r} ${r}v${r1(bar - 2 * r)}q0 ${r} ${-r} ${r}h${r1(-(w - r))}z" style="fill:${leads ? 'var(--lead)' : tone(i)}"/>`;
    if (share > now.gf + 0.002) s += text(Math.min(end + 5, right + 2), mid + 5, '!', 'class="halo" style="font-weight:800;font-size:15px;fill:var(--mval)"');
    // Pointing right: still taking on nitrogen. Pointing left: giving it off.
    const tx = left - 10;
    if (now.flow[i]) s += now.flow[i] > 0
      ? `<path d="M${tx - 3} ${r1(mid - 4)}v8l7 -4z" fill="var(--c-ink)"/>`
      : `<path d="M${tx + 3} ${r1(mid - 3.5)}v7l-6 -3.5z" fill="none" stroke="var(--c-soft)" stroke-width="1.3"/>`;
    s += text(left - 20, mid + 4, num(c.halfTime), `text-anchor="end" ${leads ? 'style="font-weight:700"' : 'class="quiet"'}`);
    s += '</g>';
  });

  // The lines, each with its value on top. Pointing at a value or a line explains it.
  const level = (key, at, label, ink, { anchor = 'middle', shift = 0, dash = '', w = 2 } = {}) => {
    const lx = at + shift;
    const room = label.length * 7.5 + 12;
    const from = anchor === 'middle' ? lx - room / 2 : anchor === 'end' ? lx - room + 6 : lx - 6;
    return `<g data-tip="${key}" style="cursor:help">`
      + line(at, top - 4, at, base, `stroke="${ink}" stroke-width="${w}" ${dash}`)
      + `<rect x="${r1(at - 6)}" y="${top - 4}" width="12" height="${r1(base - top + 4)}" fill="transparent"/>`
      + `<rect x="${r1(from)}" y="${top - 25}" width="${r1(room)}" height="23" fill="transparent"/>`
      + text(lx, top - 9, label, `text-anchor="${anchor}" style="fill:${ink};font-weight:650"`) + '</g>';
  };
  const breathe = under(now.inspired);
  const tight = zero - breathe < 34;
  s += level('inspired', breathe, num(now.inspired, 1, 1), 'var(--amb)', { dash: 'stroke-dasharray="5 4"', w: 1.8, ...(tight ? { anchor: 'end', shift: 6 } : {}) });
  s += level('ambient', zero, num(now.ambient, 1, 1), 'var(--amb)', tight ? { anchor: 'start', shift: -6 } : {});
  // At 100/100 both limits are the same line.
  const same = full - own < 3;
  if (!same) s += level('gf', own, `${num(now.gf * 100, 0)}%`, 'var(--gf)', { w: 2.5, ...(full - own < 30 ? { anchor: 'end', shift: 5 } : {}) });
  s += level(same ? 'both' : 'mvalue', full, narrow ? 'M' : 'M-value', 'var(--mval)', { w: 2.5, ...(narrow ? {} : { anchor: 'start', shift: -5 }) });
  svg.innerHTML = s;
}

export function drawOverTime(svg, { plan, samples, now, t, num, gutter, chosen, axis }) {
  const { width, height } = frame(svg, t.overTime);
  if (!width) return;
  const left = axis?.left ?? gutter + 30;
  const right = axis?.right ?? width - 18;
  const bottom = height - 26;
  const max = plan.ambientAt(plan.deepest) * 1.04;
  const x = (time) => left + (time / (axis?.maxTime ?? plan.end)) * (right - left);
  const y = (p) => bottom - (p / max) * (bottom - 8);
  const focus = chosen ?? now.leader;

  let s = '';
  for (const p of ticks(max, 5)) {
    s += line(left, y(p), right, y(p), 'stroke="var(--grid)"');
    s += text(left - 8, y(p) + 4, p ? num(p) : `0 ${t.bar}`, 'text-anchor="end" class="quiet"');
  }
  ticks(axis?.maxTime ?? plan.end, width < 500 ? 4 : 8).forEach((m, i) => {
    if (x(m) <= right - 8) s += text(x(m), bottom + 18, i ? num(m) : `0 ${t.min}`, `text-anchor="${i ? 'middle' : 'start'}" class="quiet"`);
  });
  s += `<path d="${path(samples.map((q) => [x(q.time), y(q.inspired)]))}" fill="none" stroke="var(--amb)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
  s += `<path d="${path(samples.map((q) => [x(q.time), y(q.ambient)]))}" fill="none" stroke="var(--amb)" stroke-width="1.8"/>`;
  plan.model.forEach((c, i) => {
    if (i !== focus) s += `<path data-c="${i}" d="${path(samples.map((q) => [x(q.time), y(q.tissues[i])]))}" fill="none" style="stroke:${tone(i)}" stroke-width="1.4"/>`;
  });
  s += `<path d="${path(samples.map((q) => [x(q.time), y(q.tissues[focus])]))}" fill="none" stroke="var(--lead)" stroke-width="3"/>`;
  s += line(x(now.time), 4, x(now.time), bottom, 'stroke="var(--lead)" stroke-width="1.5"');
  s += `<circle cx="${r1(x(now.time))}" cy="${r1(y(now.tissues[focus]))}" r="6" fill="var(--lead)" stroke="var(--chart)" stroke-width="2"/>`;
  svg.innerHTML = s;
}

export function drawPressure(svg, { plan, samples, now, t, num, chosen }) {
  const { width, height } = frame(svg, t.pressure);
  if (!width) return;
  const focus = chosen ?? now.leader;
  const c = plan.model[focus];
  const left = 40;
  const right = width - 24;
  const bottom = height - 40;
  const top = 8;
  const maxX = plan.ambientAt(plan.deepest) * 1.06;
  const maxY = Math.max(maxX, limitAt(c, plan.ambientAt(0)) * 1.12);
  const x = (p) => left + (p / maxX) * (right - left);
  const y = (p) => bottom - (p / maxY) * (bottom - top);
  const surface = plan.ambientAt(0);
  const at = (p, gf) => [x(p), y(limitAt(c, p, gf))];

  let s = `<defs>${HATCH('zone', 'color-mix(in srgb, var(--mval) 45%, transparent)', 6)}<clipPath id="plot"><rect x="${left}" y="${top}" width="${r1(right - left)}" height="${r1(bottom - top)}"/></clipPath></defs>`;
  for (const p of ticks(maxY, 5)) {
    s += line(left, y(p), right, y(p), 'stroke="var(--grid)"');
    s += text(left - 8, y(p) + 4, num(p), 'text-anchor="end" class="quiet"');
  }
  for (const p of ticks(maxX, 5)) if (p) s += text(x(p), bottom + 17, num(p), 'text-anchor="middle" class="quiet"');
  s += text(right, height - 5, `${t.keyAmbient} (${t.bar})`, 'text-anchor="end" class="quiet"');

  const gfLine = now.lowAt
    ? [at(surface, plan.options.gfHigh), at(plan.ambientAt(now.lowAt), plan.options.gfLow), at(maxX, plan.options.gfLow)]
    : [at(surface, now.gf), at(maxX, now.gf)];
  const ambientLine = [[x(surface), y(surface)], [x(maxX), y(maxX)]];
  s += '<g clip-path="url(#plot)">';
  s += `<path d="${path([...gfLine, ...[...ambientLine].reverse()])}Z" fill="color-mix(in srgb, var(--gf) 20%, transparent)"/>`;
  s += `<path d="${path([at(surface, 1), at(maxX, 1), ...[...gfLine].reverse()])}Z" fill="url(#zone)"/>`;
  const deep = samples.reduce((a, b) => (b.ambient > a.ambient ? b : a));
  s += line(x(surface), y(plan.fN2 * (surface - WATER_VAPOUR)), x(deep.ambient), y(deep.inspired), 'stroke="var(--amb)" stroke-width="1.5" stroke-dasharray="5 4"');
  s += `<path d="${path([[x(0), y(0)], [x(maxX), y(maxX)]])}" stroke="var(--amb)" stroke-width="1.8"/>`;
  s += `<path d="${path([at(0, 1), at(maxX, 1)])}" stroke="var(--mval)" stroke-width="2"/>`;
  s += `<path d="${path(gfLine)}" fill="none" stroke="var(--gf)" stroke-width="2"/>`;
  s += line(x(surface), top, x(surface), bottom, 'stroke="var(--c-soft)" stroke-width="1"');
  s += `<path d="${path(samples.map((q) => [x(q.ambient), y(q.tissues[focus])]))}" fill="none" stroke="var(--lead)" stroke-width="2.5" stroke-linejoin="round"/>`;
  s += '</g>';
  s += text(left + 8, top + 12, t.colP, 'class="halo quiet"');
  s += text(x(surface) + 5, bottom - 7, num(surface) + ` ${t.bar}`, 'class="halo quiet"');
  s += `<circle cx="${r1(x(now.ambient))}" cy="${r1(y(now.tissues[focus]))}" r="7" fill="var(--lead)" stroke="var(--chart)" stroke-width="2"/>`;
  svg.innerHTML = s;
}
