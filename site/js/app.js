// Connects the sliders to the engine and the charts.
import { PPO2_MAX, PPO2_WORK, limitAt, planDive } from './engine.js';
import { TEXT } from './i18n.js';
import { sample, drawProfile, drawCompartments, drawOverTime, drawPressure } from './charts.js';

const $ = (id) => document.getElementById(id);
const all = (selector) => document.querySelectorAll(selector);
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } },
};

const START = { depth: 30, bottomTime: 30, levels: null, gfLow: 40, gfHigh: 85, o2: 21, ascentRate: 9, lastStop: 3, slowFromHalf: false, skipStops: false };
const PRESETS = [[100, 100, 'presetPlain'], [20, 85, 'presetGue'], [70, 85, 'presetShallow']];
const DIALS = [
  { key: 'depth', min: 10, max: 60, expertMax: 100, step: 1, unit: 'm', help: 'helpDepth', shape: true },
  { key: 'bottomTime', min: 5, max: 90, step: 1, unit: 'min', help: 'helpBottomTime', shape: true },
  { key: 'gfLow', min: 10, max: 100, step: 5, unit: '%', help: 'helpGfLow', gf: true },
  { key: 'gfHigh', min: 40, max: 100, step: 5, unit: '%', help: 'helpGfHigh', gf: true },
  { key: 'o2', min: 21, max: 100, step: 1, unit: '%', help: 'helpO2', snap: { value: 32, name: 'EAN32', within: 2 }, state: true },
  { key: 'ascentRate', min: 3, max: 18, step: 1, unit: 'm/min', help: 'helpAscentRate', expert: true },
  { key: 'lastStop', options: [3, 6], unit: 'm', help: 'helpLastStop', expert: true },
];

const wanted = store.get('lang') ?? (navigator.language?.startsWith('nl') ? 'nl' : 'en');
let lang = Object.hasOwn(TEXT, wanted) ? wanted : 'en';
let t = TEXT[lang];
let expert = store.get('mode') === 'expert';
let dive = { ...START };
let plan;
let samples;
let pinned = null;
let time = 0;
let chosen = null;
let frameId = 0;
const maxOf = (d) => (expert && d.expertMax) || d.max;
let playing = false;
// A drawn dive: every level is { depth, until }. The rest is what the pointer is doing in the chart.
let kept = null;
let history = [];
let active = null;
let ghost = null;
let grab = null;
let room = null;
let axis = null;

// Creating a formatter is slow, and one redraw needs hundreds of numbers.
const formatters = new Map();
const num = (n, digits = 1, fixed = 0) => {
  const key = `${lang}${digits}${fixed}`;
  if (!formatters.has(key)) {
    formatters.set(key, new Intl.NumberFormat(lang, { maximumFractionDigits: digits, minimumFractionDigits: fixed }));
  }
  return formatters.get(key).format(n);
};
const pct = (share) => num(share * 100, 0);

// Settings that only exist in expert mode do not silently act in beginner mode.
const inEffect = (d) => ({
  ...d, ...(expert ? {} : { ascentRate: START.ascentRate, lastStop: START.lastStop, slowFromHalf: false }),
});
const toPlan = (d) => planDive({ ...d, gfLow: d.gfLow / 100, gfHigh: d.gfHigh / 100, o2: d.o2 / 100 });
// A pinned dive keeps the settings it was pinned with, also after a change of level.
const pin = (d) => ({ dive: inEffect(d), plan: toPlan(inEffect(d)) });
/** Write only what changed: a screen reader reads out every write to a live region. */
const say = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

/** Keep the same place in the dive when a slider changes its length. */
function place() {
  if (!plan) return { up: true, part: 0.45 };
  const up = time > plan.leaveBottom;
  return { up, part: up ? (time - plan.leaveBottom) / (plan.end - plan.leaveBottom) : time / plan.leaveBottom };
}
function recalculate() {
  const was = place();
  plan = toPlan(inEffect(dive));
  samples = sample(plan);
  time = was.up ? plan.leaveBottom + was.part * (plan.end - plan.leaveBottom) : was.part * plan.leaveBottom;
  schedule();
}
function change(values) {
  dive = { ...dive, ...values };
  if ('gfLow' in values && dive.gfLow > dive.gfHigh) dive.gfHigh = dive.gfLow;
  if ('gfHigh' in values && dive.gfHigh < dive.gfLow) dive.gfLow = dive.gfHigh;
  recalculate();
}
function schedule() {
  if (!frameId) frameId = requestAnimationFrame(() => { frameId = 0; draw(); });
}

function momentNow() {
  const now = plan.at(time);
  const lead = now.shares[now.leader];
  // A leader only means something once it limits you or is above ambient pressure.
  now.active = now.ceiling > 0.05 || lead > 0;
  return now;
}

// The expert charts are only drawn while they are on or near the screen.
const inView = new Set();
const watcher = new IntersectionObserver((entries) => {
  for (const e of entries) inView[e.isIntersecting ? 'add' : 'delete'](e.target.id);
  schedule();
}, { rootMargin: '200px' });

function draw() {
  const now = momentNow();
  const gutter = parseFloat(getComputedStyle($('dials').parentElement).paddingLeft);
  const view = { plan, samples, pinned: pinned?.plan, now, t, num, gutter, chosen };
  // The scale stands still during a drag, so the point stays under the finger.
  if (dive.levels && !grab) room = roomAround();
  axis = drawProfile($('profile'), { ...view, drawing: dive.levels && { active, ghost, room } });
  drawCompartments($('compartments'), view);
  lastNow = now;
  fillTip();
  if (inView.has('time')) {
    const sameWidth = $('time').clientWidth === $('profile').clientWidth;
    drawOverTime($('time'), { ...view, axis: sameWidth ? axis : null });
  }
  if (inView.has('pressure')) drawPressure($('pressure'), view);
  if (inView.has('numbers')) drawNumbers(now);
  const scrub = $('scrub');
  scrub.value = Math.round((time / plan.end) * 1000);
  scrub.style.setProperty('--fill', `${(time / plan.end) * 100}%`);
  scrub.setAttribute('aria-valuetext', momentText(now));
  say('moment', momentText(now));
  say('verdict', (plan.maxPpO2 > PPO2_MAX + 1e-9 ? `${t.planTooRich(num(plan.maxPpO2, 2))} ` : '') + verdictText());
  drawDials();
  drawLevels();
  drawCompare();
}

function verdictText() {
  if (plan.unfinished) return plan.options.lastStop > 3 ? t.planUnfinishedDeep : t.planUnfinished;
  if (dive.levels) return drawnText();
  if (!plan.stops.length) {
    const clear = plan.noStopLimit === null ? t.planClearLong : t.planClear(num(plan.noStopLimit));
    // Nobody should read "go straight up" as approval of a gas with too much oxygen.
    return `${clear} ${plan.maxPpO2 > PPO2_MAX + 1e-9 ? t.planGfOnly : t.planGoUp}`;
  }
  if (dive.skipStops) return skipText();
  const totals = [num(plan.firstStop), num(plan.stopMinutes), num(Math.ceil(plan.runtime - 1e-6))];
  if (!plan.noStopLimit) return t.planAlways(...totals);
  return t.planStops(num(dive.bottomTime - plan.noStopLimit), num(plan.noStopLimit), ...totals);
}

function skipText() {
  const worst = Math.max(...plan.surfacing);
  return t.planSkip(num(plan.stopMinutes), plan.surfacing.indexOf(worst) + 1, pct(worst), dive.gfHigh) + (worst > 1 ? t.planSkipOver : '');
}
function drawnText() {
  const words = plan.above.slice(0, 1).map((l) => t.drawnAbove(num(Math.ceil(l.time - 1e-6)), num(l.depth), num(l.ceiling)));
  if (!plan.stops.length) {
    // Too much oxygen, or a level above the ceiling: nothing here may sound like approval.
    const fine = plan.maxPpO2 <= PPO2_MAX + 1e-9 && !plan.above.length;
    words.push(fine ? t.drawnClear : t.drawnNoStops);
    if (fine && plan.noStopLimit > plan.leaveBottom) words.push(t.drawnStay(num(plan.noStopLimit)));
  } else if (dive.skipStops) words.push(skipText());
  else words.push(t.drawnStops(num(plan.firstStop), num(plan.stopMinutes), num(Math.ceil(plan.runtime - 1e-6))));
  return words.join(' ');
}

function momentText(now) {
  const parts = [now.kind === 'surface' ? t.nowSurface(num(now.time, 0)) : t.now(num(now.time, 0), num(now.depth, 0))];
  const lead = now.shares[now.leader];
  const c = plan.model[now.leader];
  if (lead > 0) parts.push(t.nowLeads(c.number, num(c.halfTime), pct(lead), pct(now.gf)));
  else if (now.ceiling > 0.05) parts.push(t.nowCeiling(num(now.ceiling), c.number));
  else parts.push(t.nowBelow);
  const filling = now.flow.filter((f) => f > 0).length;
  if (now.flow.every((f) => f === 0)) return `${parts[0]} ${t.nowBalance}`;
  parts.push(filling ? t.nowFilling(filling) : t.nowEmptying);
  return parts.join(' ');
}

/* Controls */
// A named value on a slider: click it, or drag close to it and the slider settles there.
const snapMark = ({ key, min, max, snap }) =>
  `<div class="marks"><button type="button" style="--at:${((snap.value - min) / (max - min)).toFixed(4)}" data-set="${key}" data-value="${snap.value}" aria-label="${snap.name}, ${t[key]} ${snap.value}%">${snap.name}</button></div>`;
function buildDials() {
  $('dials').innerHTML = DIALS.map((d) => `
    <div class="dial${d.gf ? ' is-gf' : ''}${d.expert ? ' expert' : ''}${d.shape ? ' by-slider' : ''}">
      <label ${d.options ? '' : `for="d-${d.key}"`}><span>${t[d.key]}</span><output id="o-${d.key}" aria-live="off"></output></label>
      ${d.options
    ? `<div class="choice" role="group" aria-label="${t[d.key]}">${d.options.map((o) => `<button type="button" data-set="${d.key}" data-value="${o}">${o} ${d.unit}</button>`).join('')}</div>`
    : `<input type="range" id="d-${d.key}" data-dial="${d.key}" min="${d.min}" max="${maxOf(d)}" step="${d.step}">${d.snap ? snapMark(d) : ''}`}
      ${d.state ? `<p class="state" id="s-${d.key}"></p>` : ''}<p>${t[d.help]}</p>
    </div>`).join('');
  $('presets').innerHTML = PRESETS.map(([low, high, name]) =>
    `<button type="button" data-low="${low}" data-high="${high}"><b>${low}/${high}</b><span>${t[name]}</span></button>`).join('');
}
function drawDials() {
  for (const d of DIALS) {
    if (!d.options) $(`o-${d.key}`).innerHTML = `${num(dive[d.key])} <small>${d.unit}</small>`;
    all(`[data-set="${d.key}"]`).forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.value) === dive[d.key])));
    if (!d.options) {
      const input = $(`d-${d.key}`);
      input.value = dive[d.key];
      input.style.setProperty('--fill', `${((dive[d.key] - d.min) / (maxOf(d) - d.min)) * 100}%`);
    }
  }
  all('#presets button').forEach((b) =>
    b.setAttribute('aria-pressed', String(Number(b.dataset.low) === dive.gfLow && Number(b.dataset.high) === dive.gfHigh)));
  $('skip').checked = dive.skipStops;
  $('slow').checked = dive.slowFromHalf;
  $('pin').textContent = pinned ? t.unpin : t.pin;
  drawOxygen();
}

function drawOxygen() {
  const p = plan.maxPpO2;
  const beyond = p > PPO2_MAX + 1e-9;
  const mod = Math.floor(((PPO2_WORK * 100) / dive.o2 - plan.ambientAt(0)) * 10);
  $('s-o2').textContent = t.oxygenState(num(p, 2), pct(plan.cns), beyond);
  const words = [];
  if (beyond) words.push(t.cnsDanger(num(p, 2), mod));
  else if (p > PPO2_WORK + 1e-9) words.push(t.cnsHigh(num(p, 2), mod));
  else if (dive.o2 > 40) words.push(t.cnsRich(mod));
  if (plan.cns > 1) words.push(t.cnsOver(pct(plan.cns), beyond));
  $('warn').hidden = !words.length;
  for (const id of ['warn', 's-o2']) $(id).classList.toggle('danger', beyond || plan.cns > 1);
  // Only the first sentence follows the colon, so the next one needs a capital.
  say('warn', words.length ? `${t.cnsWarning} ${words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join(' ')}` : '');
}

function drawCompare() {
  $('compare').hidden = !pinned;
  if (!pinned) return;
  // Expert settings are only listed when they differ from the default.
  const extras = (d) => [
    d.ascentRate !== START.ascentRate && `${t.ascentRate.toLowerCase()} ${num(d.ascentRate)} m/min`,
    d.lastStop !== START.lastStop && `${t.lastStop.toLowerCase()} ${d.lastStop} m`,
    d.slowFromHalf && t.slowFromHalf.toLowerCase(),
  ].filter(Boolean).map((x) => `, ${x}`).join('');
  const describe = (d, p) => ({
    [t.rowSettings]: `${d.levels ? p.levels.map((l) => t.levelText(num(l.depth), num(l.until))).join(', ') : `${num(d.depth)} m, ${num(d.bottomTime)} min`}, GF ${d.gfLow}/${d.gfHigh}, ${d.o2}% O₂${extras(d)}`,
    [t.rowFirst]: p.stops.length ? `${num(p.firstStop)} m` : t.none,
    [t.rowStops]: `${num(d.skipStops ? 0 : p.stopMinutes)} min`,
    [t.rowRun]: `${num(Math.ceil(p.runtime - 1e-6))} min`,
    [t.rowShare]: `${pct(Math.max(...p.surfacing))}%`,
    [t.rowSlow]: `${num(p.atSurface[8], 2, 2)} bar`,
  });
  const a = describe(pinned.dive, pinned.plan);
  const b = describe(inEffect(dive), plan);
  $('compare').innerHTML = `<table><caption>${t.compare}</caption><thead><tr><th scope="col">${t.measure}</th><th scope="col">${t.pinnedCol}</th><th scope="col">${t.nowCol}</th></tr></thead><tbody>${
    Object.keys(a).map((k) => `<tr><td>${k}</td><td>${a[k]}</td><td class="${a[k] === b[k] ? '' : 'differs'}">${b[k]}</td></tr>`).join('')}</tbody></table>`;
}

function drawNumbers(now) {
  const rows = plan.model.map((c, i) => {
    const limit = now.ambient / c.b + c.a;
    return `<tr class="${i === now.leader && now.active ? 'leads' : ''}"><td>${c.number}</td><td>${num(c.halfTime)} min</td><td>${num(c.a, 4, 4)}</td><td>${num(c.b, 4, 4)}</td><td>${num(now.tissues[i], 3, 3)}</td><td>${num(limit, 3, 3)}</td><td>${now.shares[i] > 0 ? `${pct(now.shares[i])}%` : '0%'}</td><td>${[t.emptyingMark, t.balanceMark, t.fillingMark][now.flow[i] + 1]}</td></tr>`;
  }).join('');
  $('numbers').innerHTML = `<table><caption>${t.numbers}</caption><thead><tr><th scope="col">${t.colNr}</th><th scope="col">${t.colHalf}</th><th scope="col">a</th><th scope="col">b</th><th scope="col">${t.colP}</th><th scope="col">${t.colM}</th><th scope="col">${t.colShare}</th><th scope="col">${t.colDirection}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function buildKey() {
  const mark = (inner) => `<svg viewBox="0 0 20 12" aria-hidden="true">${inner}</svg>`;
  const stroke = (color, dash = '') => mark(`<path d="M0 6h20" stroke="${color}" stroke-width="2.4" ${dash}/>`);
  $('key').innerHTML = [
    [mark('<rect x="4" width="12" height="12" rx="2" fill="var(--n-slow)"/>'), t.keyTissue],
    [mark('<rect x="4" width="12" height="12" rx="2" fill="var(--lead)"/>'), t.keyLeader],
    [stroke('var(--mval)'), t.keyMvalue],
    [stroke('var(--gf)'), t.keyGf],
    [stroke('var(--amb)'), t.keyAmbient],
    [stroke('var(--amb)', 'stroke-dasharray="5 3"'), t.keyInspired],
    [mark('<path d="M7 1.5v9l8 -4.5z" fill="var(--c-ink)"/>'), t.fillingMark],
    [mark('<path d="M13 2v8l-7 -4z" fill="none" stroke="var(--c-soft)" stroke-width="1.4"/>'), t.emptyingMark],
  ].map(([svg, words]) => `<li>${svg}${words}</li>`).join('');
}

function buildPick() {
  $('pick').innerHTML = `<option value="">${t.followLeader}</option>${
    plan.model.map((c, i) => `<option value="${i}">${t.pressureFor(c.number, num(c.halfTime))}</option>`).join('')}`;
  $('pick').value = chosen ?? '';
}

function applyText() {
  t = TEXT[lang];
  document.documentElement.lang = lang;
  document.title = t.title;
  all('[data-t]').forEach((el) => { el.textContent = t[el.dataset.t]; });
  all('[data-t-aria]').forEach((el) => el.setAttribute('aria-label', t[el.dataset.tAria]));
  all('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
  $('play').setAttribute('aria-label', playing ? t.pause : t.play);
  buildDials();
  buildKey();
  buildPick();
}
function applyMode() {
  document.body.classList.toggle('is-expert', expert);
  all('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.mode === 'expert') === expert)));
  if (!expert) {
    chosen = null;
    $('pick').value = '';
    dive.depth = Math.min(dive.depth, DIALS[0].max);
    if (dive.levels) dive.levels = dive.levels.map(tidy);
    if (['time', 'pressure'].includes($('sea').dataset.tab)) showTab('profile');
  }
}
function showTab(name) {
  $('sea').dataset.tab = name;
  all('[data-show]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.show === name)));
}

function play(on) {
  playing = on;
  $('play').setAttribute('aria-pressed', String(on));
  $('play').setAttribute('aria-label', on ? t.pause : t.play);
  if (!on) return;
  if (time >= plan.end - 0.01) time = 0;
  let last = performance.now();
  const step = (at) => {
    if (!playing) return;
    time = Math.min(plan.end, time + ((at - last) / 14000) * plan.end);
    last = at;
    draw();
    if (time >= plan.end) play(false); else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const TRIES = {
  low() {
    pinned = pin({ ...START, depth: 45, bottomTime: 25, gfLow: 20, gfHigh: 85 });
    dive = { ...START, depth: 45, bottomTime: 25, gfLow: 70, gfHigh: 85 };
  },
  draw() {
    showTab('profile');
    if (kept) history.push(kept);
    pinned = pin({ ...START, bottomTime: 50 });
    dive = { ...START, levels: [{ depth: 30, until: 20 }, { depth: 18, until: 35 }, { depth: 10, until: 50 }] };
  },
  limit() { pinned = null; dive = { ...START, bottomTime: 12 }; },
  skip() { pinned = null; dive = { ...START, depth: 40, bottomTime: 25, skipStops: true }; },
};

/* Draw your own dive */
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const LONGEST = 240;
const tidy = (l) => ({ depth: clamp(Math.round(l.depth), 3, maxOf(DIALS[0])), until: clamp(Math.round(l.until), 1, LONGEST) });
const firstLevel = () => [{ depth: dive.depth, until: dive.bottomTime }];

/** Spare room below and after the dive. The steps keep the scale from moving with every change. */
function roomAround() {
  const deepest = Math.max(plan.deepest, pinned?.plan.deepest ?? 0);
  const longest = Math.max(plan.end, pinned?.plan.end ?? 0);
  return {
    depth: Math.min(Math.max(maxOf(DIALS[0]), deepest), Math.max(40, Math.ceil((deepest * 1.25) / 10) * 10)) * 1.06,
    time: Math.max(60, Math.ceil((longest * 1.15) / 15) * 15),
  };
}
function showLevels(levels, i, corner = 'until') {
  dive = { ...dive, levels: levels.map(tidy) };
  active = i === null ? null : { i, corner };
  recalculate();
  if (active) time = plan.levels[i][corner];
}
/** The end of a level moves that end. The start also moves the moment you leave the level before it. */
function slide({ i, corner, before }, { until, depth }) {
  if (corner === 'until') { showLevels(before.with(i, { until, depth }), i); return; }
  const levels = before.with(i, { ...before[i], depth });
  // How long the way there takes follows from the new depth, so calculate twice.
  for (let round = 0; round < (i ? 2 : 1); round += 1) {
    if (i) levels[i - 1] = { ...before[i - 1], until: until - (plan.levels[i].arrive - plan.levels[i - 1].until) };
    showLevels(levels, i, corner);
  }
}
/** The levels as they are on screen. Reaching a level can take longer than drawn: then its end moves. */
const shown = () => plan.levels.map(({ depth, until }) => ({ depth, until }));
const settle = () => { dive.levels = shown(); };
function setLevels(levels, i) {
  history.push(dive.levels);
  showLevels(levels, i);
  settle();
}
function addLevel(point) {
  const level = tidy(point);
  const levels = shown();
  const after = levels.findIndex((l) => l.until >= level.until);
  const i = after < 0 ? levels.length : after;
  setLevels(levels.toSpliced(i, levels[i]?.until === level.until ? 1 : 0, level), i);
}
function leaveDrawing() {
  kept = dive.levels ?? kept;
  [active, ghost, grab] = [null, null, null];
}
function toggleDrawing() {
  if (dive.levels) { leaveDrawing(); change({ levels: null }); return; }
  showTab('profile');
  showLevels(kept ?? firstLevel(), null);
  settle();
}
function drawLevels() {
  const on = Boolean(dive.levels);
  document.body.classList.toggle('is-drawing', on);
  $('draw').setAttribute('aria-pressed', String(on));
  $('levels').hidden = !on;
  if (!on) return;
  const rows = $('rows');
  const shape = `${lang} ${plan.levels.length} ${maxOf(DIALS[0])}`;
  if (rows.dataset.shape !== shape) {
    rows.dataset.shape = shape;
    rows.innerHTML = plan.levels.map((l, i) => `<li><span>${t.levelNr(i + 1)}</span>
      <input type="number" inputmode="numeric" data-row="${i}" data-part="depth" min="3" max="${maxOf(DIALS[0])}" aria-label="${t.levelDepth(i + 1)}"> ${t.levelUntil}
      <input type="number" inputmode="numeric" data-row="${i}" data-part="until" min="1" max="${LONGEST}" aria-label="${t.levelEnd(i + 1)}">
      <button type="button" data-remove="${i}" aria-label="${t.levelRemove(i + 1)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></li>`).join('');
  }
  plan.levels.forEach((l, i) => {
    const row = rows.children[i];
    row.classList.toggle('active', i === active?.i);
    row.classList.toggle('above', plan.above.some((a) => a.time === l.arrive));
    // Leave the number alone that someone is typing.
    row.querySelectorAll('input').forEach((el) => { if (el !== document.activeElement) el.value = l[el.dataset.part]; });
    row.querySelector('button').disabled = plan.levels.length === 1;
  });
  $('undo').disabled = !history.length;
  $('more').disabled = plan.levels.at(-1).until >= LONGEST;
}

/* Explanations in the compartment chart. They follow the numbers while the dive plays. */
let lastNow = null;
let tip = null;
function tipText() {
  const now = lastNow;
  const fixed = { inspired: () => t.tipInspired(num(now.inspired, 1, 1)), ambient: () => t.tipAmbient(num(now.ambient, 1, 1)),
    gf: () => t.tipGf(num(now.gf * 100, 0), now.needs), mvalue: () => t.tipMvalue, both: () => t.tipBoth };
  if (fixed[tip.key]) return fixed[tip.key]();
  const c = plan.model[tip.key];
  const share = now.shares[tip.key];
  return t.tipRow(Number(tip.key) + 1, num(c.halfTime), num(now.tissues[tip.key], 2, 2), share > 0.005 ? pct(share) : null, num(limitAt(c, now.ambient), 2, 2));
}
function fillTip() {
  $('tip').hidden = !tip;
  if (!tip) return;
  $('tip').textContent = tipText();
  const { offsetWidth: w, offsetHeight: h } = $('tip');
  $('tip').style.left = `${Math.max(8, Math.min(tip.x + 14, document.documentElement.clientWidth - w - 8))}px`;
  $('tip').style.top = `${tip.y + 20 + h > innerHeight - 8 ? tip.y - h - 12 : tip.y + 20}px`;
}
function pointAt(e) {
  const key = e.target.closest?.('#compartments [data-tip]')?.dataset.tip;
  tip = key ? { key, x: e.clientX, y: e.clientY } : null;
  fillTip();
}
$('compartments').addEventListener('pointermove', pointAt);
$('compartments').addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { tip = null; fillTip(); } });
document.addEventListener('pointerdown', pointAt);
document.addEventListener('scroll', () => { if (tip) { tip = null; fillTip(); } }, { passive: true });

/* Events */
let dragging = false;
document.addEventListener('pointerdown', (e) => { dragging = Boolean(e.target.dataset?.dial); });
for (const end of ['pointerup', 'pointercancel', 'keydown']) document.addEventListener(end, () => { dragging = false; });
document.addEventListener('input', (e) => {
  const { dial } = e.target.dataset;
  if (dial) {
    const snap = DIALS.find((d) => d.key === dial).snap;
    const value = Number(e.target.value);
    // Only while dragging: the arrow keys still reach every step.
    change({ [dial]: dragging && Math.abs(value - snap?.value) <= snap?.within ? snap.value : value });
  }
  if (e.target.id === 'scrub') { play(false); time = (e.target.value / 1000) * plan.end; schedule(); }
  if (e.target.id === 'skip') change({ skipStops: e.target.checked });
  if (e.target.id === 'slow') change({ slowFromHalf: e.target.checked });
  if (e.target.id === 'pick') { chosen = e.target.value === '' ? null : Number(e.target.value); schedule(); }
});
document.addEventListener('change', (e) => {
  const { row, part } = e.target.dataset;
  if (row === undefined) return;
  const i = Number(row);
  if (e.target.value !== '') setLevels(shown().with(i, { ...shown()[i], [part]: Number(e.target.value) }), i);
  e.target.value = dive.levels[i][part];
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, [data-c]');
  if (!b) return;
  const d = b.dataset;
  if (d.lang) { lang = d.lang; store.set('lang', lang); applyText(); schedule(); }
  if (d.mode) { expert = d.mode === 'expert'; store.set('mode', d.mode); applyMode(); buildDials(); recalculate(); }
  if (d.show) { showTab(d.show); schedule(); }
  if (d.set) change({ [d.set]: Number(d.value) });
  if (d.low) change({ gfLow: Number(d.low), gfHigh: Number(d.high) });
  if (d.c && expert) { chosen = chosen === Number(d.c) ? null : Number(d.c); $('pick').value = chosen ?? ''; schedule(); }
  if (d.try) {
    leaveDrawing();
    TRIES[d.try]();
    recalculate();
    // Draw first: a list that appears after scrolling would push the page along. On a phone the
    // chart sticks to the top, so scrolling it into view would do nothing.
    draw();
    scrollTo({ top: document.querySelector('.air').offsetHeight });
  }
  if (d.remove) { setLevels(shown().toSpliced(Number(d.remove), 1), null); $('more').focus(); }
  if (b.id === 'draw') toggleDrawing();
  if (b.id === 'more') { const last = shown().at(-1); addLevel({ depth: last.depth * 0.6, until: last.until + 10 }); }
  if (b.id === 'undo') showLevels(history.pop(), null);
  if (b.id === 'restart') setLevels(firstLevel(), 0);
  if (b.id === 'play') play(!playing);
  if (b.id === 'pin') { pinned = pinned ? null : pin(dive); schedule(); }
  if (b.id === 'theme') {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    store.set('theme', next);
  }
});

// The dive chart: drag through time, or draw levels.
const profile = $('profile');
const under = (e) => {
  const box = profile.getBoundingClientRect();
  return {
    until: ((e.clientX - box.left - axis.left) / (axis.right - axis.left)) * axis.maxTime,
    depth: ((e.clientY - box.top - axis.top) / (axis.bottom - axis.top)) * axis.maxDepth,
  };
};
const inWater = (p) => p.until >= 0.5 && p.until <= Math.min(axis.maxTime, LONGEST) && p.depth >= 1 && p.depth <= axis.maxDepth;
/** The nearest corner under the pointer or finger, if there is one within reach. */
function cornerAt(e) {
  if (!dive.levels) return null;
  const box = profile.getBoundingClientRect();
  let best = null;
  let reach = 22;
  plan.levels.forEach((l, i) => {
    for (const corner of ['until', 'arrive']) {
      const dx = axis.left + (l[corner] / axis.maxTime) * (axis.right - axis.left) - (e.clientX - box.left);
      const dy = axis.top + (l.depth / axis.maxDepth) * (axis.bottom - axis.top) - (e.clientY - box.top);
      if (Math.hypot(dx, dy) < reach) { reach = Math.hypot(dx, dy); best = { i, corner }; }
    }
  });
  return best;
}
const scrubTo = (e) => { time = clamp(under(e).until, 0, plan.end); schedule(); };
let press = null;
profile.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || e.button) return;
  play(false);
  // First take over a number that someone was still typing.
  if (document.activeElement?.dataset.row) document.activeElement.blur();
  const corner = cornerAt(e);
  press = { x: e.clientX, y: e.clientY, corner };
  if (dive.levels && !corner) return; // a click adds a level, a swipe scrolls the page
  profile.setPointerCapture(e.pointerId);
  if (!dive.levels) { scrubTo(e); return; }
  grab = { ...corner, id: e.pointerId, before: shown(), moved: false };
  ghost = null;
  showLevels(grab.before, grab.i, grab.corner);
});
profile.addEventListener('pointermove', (e) => {
  if (grab) {
    if (e.pointerId !== grab.id) return; // a second finger
    // The first few pixels are a click on the point, not a move.
    if (!grab.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4) return;
    if (!grab.moved) history.push(grab.before);
    grab.moved = true;
    slide(grab, under(e));
  } else if (!dive.levels) {
    if (profile.hasPointerCapture(e.pointerId)) scrubTo(e);
  } else if (e.pointerType === 'mouse') {
    const p = under(e);
    const spot = tidy(p);
    ghost = !cornerAt(e) && inWater(p) ? { time: spot.until, depth: spot.depth } : null;
    schedule();
  }
});
for (const end of ['pointerup', 'pointercancel']) {
  profile.addEventListener(end, (e) => { if (grab?.id === e.pointerId) { grab = null; settle(); schedule(); } });
}
profile.addEventListener('pointerleave', () => { if (ghost) { ghost = null; schedule(); } });
profile.addEventListener('click', (e) => {
  if (!dive.levels || press?.corner || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) return;
  const p = under(e);
  if (!inWater(p)) return;
  ghost = null;
  addLevel(p);
});
// Dragging a point must not scroll the page along on a phone.
profile.addEventListener('touchstart', (e) => { if (cornerAt(e.touches[0])) e.preventDefault(); }, { passive: false });

// On narrow screens the expert charts join the tabs at the top.
const narrow = matchMedia('(max-width: 899px)');
const arrange = () => {
  const panels = [document.querySelector('.p-time'), document.querySelector('.p-pressure')];
  if (narrow.matches) panels.forEach((p) => $('sea').insertBefore(p, document.querySelector('.clock')));
  else $('deep').append(...panels);
  // The chart stays in view on a phone, so the key and the text scroll away to leave room for the sliders.
  if (narrow.matches) { $('sea').after($('key')); $('verdict').after($('moment')); } else $('sea').append($('key'), $('moment'));
  schedule();
};
narrow.addEventListener('change', arrange);

plan = toPlan(dive);
samples = sample(plan);
time = plan.leaveBottom + 0.45 * (plan.end - plan.leaveBottom);
applyMode();
applyText();
showTab('profile');
arrange();
new ResizeObserver(schedule).observe($('sea'));
for (const id of ['time', 'pressure', 'numbers']) watcher.observe($(id));
document.fonts?.ready.then(schedule);
