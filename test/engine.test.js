import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AIR_N2, WATER_VAPOUR, ZHL16B, ZHL16C, ceilingOf, cnsPerMinute, limitAt, load, planDive, shareOf,
} from '../site/js/engine.js';

const reference = JSON.parse(readFileSync(new URL('./reference.json', import.meta.url), 'utf8'));
// The settings DecoTengu uses, so that both programs dive the same dive.
const DECOTENGU = { barPerMetre: 0.09985, descentRate: 20, ascentRate: 10 };
const written = (plan) => plan.stops.map((s) => `${s.depth}/${s.minutes}`).join(' ');
const close = (actual, expected, margin = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= margin, `${actual} is not ${expected}`);

test('ZHL-16C coefficients', () => {
  assert.deepEqual(ZHL16C.map((c) => c.halfTime),
    [5, 8, 12.5, 18.5, 27, 38.3, 54.3, 77, 109, 146, 187, 239, 305, 390, 498, 635]);
  assert.deepEqual(ZHL16C.map((c) => c.a),
    [1.1696, 1, 0.8618, 0.7562, 0.62, 0.5043, 0.441, 0.4, 0.375, 0.35, 0.3295, 0.3065, 0.2835, 0.261, 0.248, 0.2327]);
  assert.deepEqual(ZHL16C.map((c) => c.b),
    [0.5578, 0.6514, 0.7222, 0.7825, 0.8126, 0.8434, 0.8693, 0.891, 0.9092, 0.9222, 0.9319, 0.9403, 0.9477, 0.9544, 0.9602, 0.9653]);
});

test('one compartment by hand: the worked example in the DecoTengu manual', () => {
  // EAN32, surface 1 bar, 1 bar per 10 m: down to 30 m at 20 m/min, 20 min there, up to 10 m at 10 m/min.
  const first = [ZHL16B[0]];
  let p = load(first, [AIR_N2 * (1 - WATER_VAPOUR)], 1, 2, 1.5, 0.68);
  close(p[0], 0.919397, 2e-6);
  p = load(first, p, 4, 0, 20, 0.68);
  close(p[0], 2.56749, 2e-6);
  p = load(first, p, 4, -1, 2, 0.68);
  close(p[0], 2.42184, 2e-6);
  close(ceilingOf(first[0], 2.56749, 0.3), 1.790727, 2e-6);
  close(ceilingOf(first[0], 2.42184, 0.3), 1.673061, 2e-6);
});

test('no-stop limits equal DecoTengu to the minute', () => {
  for (const [depth, o2, low, high, limit] of reference.noStopLimits) {
    const plan = planDive({ ...DECOTENGU, depth, bottomTime: 10, o2: o2 / 100, gfLow: low / 100, gfHigh: high / 100 });
    assert.equal(plan.noStopLimit, limit, `${depth} m on ${o2}% with GF ${low}/${high}`);
  }
});

test('stops equal DecoTengu, or start one stop later', () => {
  // DecoTengu sometimes looks for its first stop 3 m deeper. That moves a minute here and there.
  let equal = 0;
  for (const [depth, bottomTime, o2, low, high, stops] of reference.dives) {
    const plan = planDive({ ...DECOTENGU, depth, bottomTime, o2: o2 / 100, gfLow: low / 100, gfHigh: high / 100 });
    if (written(plan) === stops) { equal += 1; continue; }
    const name = `${depth} m, ${bottomTime} min, ${o2}%, GF ${low}/${high}: ${written(plan)}, expected ${stops}`;
    const theirs = stops.split(' ').map((s) => s.split('/').map(Number));
    assert.equal(theirs[0][0], plan.firstStop + 3, name);
    assert.ok(Math.abs(theirs.reduce((sum, [, m]) => sum + m, 0) - plan.stopMinutes) <= 3, name);
  }
  assert.ok(equal / reference.dives.length > 0.92, `only ${equal} of ${reference.dives.length} are equal`);
});

test('dives in the DecoTengu manual', () => {
  const dive = { ...DECOTENGU, depth: 35, bottomTime: 40, o2: 0.21 };
  assert.equal(written(planDive({ ...dive, gfLow: 0.3, gfHigh: 0.85, model: ZHL16B })), '18/1 15/1 12/4 9/6 6/10 3/22');
  assert.equal(planDive({ ...dive, gfLow: 0.3, gfHigh: 0.85 }).stopMinutes, 52);
  assert.equal(planDive({ ...dive, gfLow: 0.2, gfHigh: 0.9 }).stopMinutes, 48);
});

test('no dive on the sliders breaks its own limits', () => {
  for (const depth of [10, 18, 30, 45, 60, 80, 100]) {
    for (const bottomTime of [5, 20, 45, 90]) {
      for (const [gfLow, gfHigh] of [[0.2, 0.85], [0.4, 0.85], [0.7, 0.85], [1, 1]]) {
        for (const o2 of [0.21, 0.32, 1]) {
          for (const lastStop of [3, 6]) {
            const plan = planDive({ depth, bottomTime, gfLow, gfHigh, o2, lastStop });
            const name = `${depth} m, ${bottomTime} min, ${o2}, GF ${gfLow}/${gfHigh}, last stop ${lastStop}`;
            assert.ok(plan.surfacing.every(Number.isFinite) && Number.isFinite(plan.cns), name);
            if (plan.unfinished) continue;
            assert.ok(Math.max(...plan.surfacing) <= gfHigh + 1e-6, `surfaces past GF-High: ${name}`);
            for (const s of plan.segments.filter((q) => q.kind === 'stop')) {
              assert.ok(plan.at(s.start + 0.001).ceiling <= s.from + 0.05, `stop above the ceiling: ${name}`);
              assert.ok(s.from >= lastStop, name);
            }
          }
        }
      }
    }
  }
});

test('the diver never goes above the ceiling that is drawn', () => {
  let without = 0;
  for (const depth of [12, 18, 24, 30, 36, 45, 60]) for (const bottomTime of [5, 10, 15, 20, 30, 50]) {
    for (const [gfLow, gfHigh] of [[10, 70], [20, 85], [40, 85], [70, 85], [100, 100]]) for (const o2 of [0.21, 0.32]) {
      const plan = planDive({ depth, bottomTime, gfLow: gfLow / 100, gfHigh: gfHigh / 100, o2 });
      if (!plan.stops.length) without += 1;
      for (let time = 0; time <= plan.runtime; time += 0.25) {
        const now = plan.at(time);
        assert.ok(now.depth >= now.ceiling - 0.02,
          `${depth} m, ${bottomTime} min, GF ${gfLow}/${gfHigh}, minute ${time}: at ${now.depth} m, ceiling ${now.ceiling} m`);
      }
    }
  }
  assert.ok(without > 50, `only ${without} dives without stops`);
});

test('the no-stop limit is the last minute without stops', () => {
  for (const depth of [15, 21, 30, 42, 60]) {
    const dive = { depth, gfLow: 0.4, gfHigh: 0.85 };
    const limit = planDive({ ...dive, bottomTime: 5 }).noStopLimit;
    assert.equal(planDive({ ...dive, bottomTime: limit }).stops.length, 0);
    assert.ok(planDive({ ...dive, bottomTime: limit + 1 }).stops.length > 0);
  }
});

test('GF-Low moves the stops, not the no-stop limit', () => {
  const dive = { depth: 45, bottomTime: 25, gfHigh: 0.85 };
  const deep = planDive({ ...dive, gfLow: 0.2 });
  const shallow = planDive({ ...dive, gfLow: 0.7 });
  assert.equal(deep.noStopLimit, shallow.noStopLimit);
  assert.ok(deep.firstStop > shallow.firstStop);
});

test('any minute can be looked up', () => {
  const plan = planDive({ depth: 40, bottomTime: 30, gfLow: 0.4, gfHigh: 0.85 });
  for (const s of plan.segments.slice(1)) {
    const before = plan.at(s.start - 1e-7);
    const after = plan.at(s.start + 1e-7);
    before.tissues.forEach((p, i) => close(p, after.tissues[i], 1e-5));
  }
  assert.ok(plan.at(0).flow.every((f) => f === 0), 'in balance before the dive');
  assert.equal(plan.at(10).gf, 0.4);
  assert.equal(plan.at(plan.runtime + 1).gf, 0.85);
  close(shareOf(ZHL16C[3], limitAt(ZHL16C[3], 2, 0.6), 2), 0.6);
});

test('skipping the stops goes past the limit', () => {
  const plan = planDive({ depth: 45, bottomTime: 25, gfLow: 0.4, gfHigh: 0.85, skipStops: true });
  assert.ok(plan.stops.length > 0, 'still knows which stops were needed');
  assert.ok(!plan.segments.some((s) => s.kind === 'stop'));
  assert.ok(Math.max(...plan.surfacing) > 1);
});

test('a dive that cannot be finished says so', () => {
  assert.equal(planDive({ depth: 60, bottomTime: 80, gfLow: 0.2, gfHigh: 0.85, lastStop: 6 }).unfinished, true);
  assert.equal(planDive({ depth: 30, bottomTime: 30, gfLow: 0.4, gfHigh: 0.85 }).unfinished, false);
});

test('CNS clock follows the NOAA limits', () => {
  for (const [ppO2, minutes] of [[0.6, 720], [0.7, 570], [0.8, 450], [0.9, 360], [1, 300], [1.1, 240],
    [1.2, 210], [1.3, 180], [1.4, 150], [1.5, 120], [1.6, 45]]) close(1 / cnsPerMinute(ppO2), minutes, 1e-6);
  close(1 / cnsPerMinute(1.35), 165, 1e-6);
  assert.equal(cnsPerMinute(0.5), 0);
  assert.equal(cnsPerMinute(2.5), cnsPerMinute(1.6));
  const plan = planDive({ depth: 30, bottomTime: 30, gfLow: 0.4, gfHigh: 0.85, o2: 0.32 });
  close(plan.maxPpO2, 0.32 * 4.01325);
  assert.ok(plan.cns > 0.15 && plan.cns < 0.19);
});

/* Multi-level dives */
const brief = (plan) => ({
  stops: written(plan), runtime: plan.runtime.toFixed(6), limit: plan.noStopLimit, cns: plan.cns.toFixed(9),
  tissues: plan.atSurface.map((p) => p.toFixed(9)),
});
const GF = [[0.1, 0.7], [0.2, 0.85], [0.4, 0.85], [0.7, 0.85], [1, 1]];

test('cutting one level in two changes nothing', () => {
  for (const depth of [18, 31, 45]) for (const until of [20, 40]) for (const [gfLow, gfHigh] of GF) {
    const one = planDive({ depth, bottomTime: until, gfLow, gfHigh });
    const two = planDive({ levels: [{ depth, until: 9 }, { depth, until }], gfLow, gfHigh });
    assert.deepEqual({ ...brief(two), limit: 0 }, { ...brief(one), limit: 0 });
    assert.equal(two.above.length, 0);
  }
});

test('drawing the calculated stops by hand leaves the rest of the stops the same', () => {
  let compared = 0;
  for (const depth of [30, 40, 45, 60]) for (const until of [20, 35, 60]) for (const [gfLow, gfHigh] of GF) {
    const plan = planDive({ depth, bottomTime: until, gfLow, gfHigh });
    for (let n = 1; n < plan.stops.length; n += 1) {
      const levels = [{ depth, until }, ...plan.segments.filter((s) => s.kind === 'stop').slice(0, n)
        .map((s) => ({ depth: s.from, until: s.start + s.minutes }))];
      const drawn = planDive({ levels, gfLow, gfHigh });
      const name = `${depth} m, ${until} min, GF ${gfLow}/${gfHigh}, ${n} stops drawn`;
      assert.deepEqual(drawn.above, [], name);
      if (!drawn.stops.length) continue; // may go straight up, where a schedule still takes one minute per stop
      assert.equal(written(drawn), plan.stops.slice(n).map((s) => `${s.depth}/${s.minutes}`).join(' '), name);
      close(drawn.runtime, plan.runtime, 1e-6);
      compared += 1;
    }
  }
  assert.ok(compared > 150, `only ${compared} compared`);
});

test('multi-level dives keep to their own limits', () => {
  // Fixed pseudo-random dives, so a failure can be repeated.
  let seed = 7;
  const pick = (from, to) => { seed = (seed * 16807) % 2147483647; return from + (seed % (to - from + 1)); };
  let clean = 0;
  let broken = 0;
  let passed = 0;
  for (let i = 0; i < 1500; i += 1) {
    let until = 0;
    const levels = Array.from({ length: pick(2, 5) }, () => ({ depth: pick(3, 60), until: until += pick(1, 25) }));
    const [gfLow, gfHigh] = GF[pick(0, GF.length - 1)];
    const plan = planDive({ levels, gfLow, gfHigh, o2: pick(21, 36) / 100, lastStop: pick(0, 3) ? 3 : 6, slowFromHalf: pick(0, 3) === 0 });
    const name = `dive ${i}: ${levels.map((l) => `${l.depth}/${l.until}`).join(' ')}, GF ${gfLow}/${gfHigh}`;
    if (plan.unfinished) continue;
    assert.ok(Math.max(...plan.surfacing) <= gfHigh + 1e-6, `surfaces past GF-High: ${name}`);
    plan.levels.forEach((l, k) => {
      assert.ok(l.until >= l.arrive - 1e-9 && (!k || l.arrive >= plan.levels[k - 1].until), `levels overlap: ${name}`);
    });
    if (plan.above.length) broken += 1; else clean += 1;
    // Coming up again past the stop that already counted must not make the ceiling jump.
    for (const s of plan.segments.filter((q) => q.kind === 'ascent' && q.held && q.held === q.anchor && q.from > q.held && q.to < q.held)) {
      const passing = s.start + ((s.from - s.held) / (s.from - s.to)) * s.minutes;
      close(plan.at(passing - 0.01).ceiling, plan.at(passing + 0.01).ceiling, 0.3);
      passed += 1;
    }
    // Without a reported level the diver never crosses the ceiling. The calculated part never does.
    for (let time = plan.above.length ? plan.leaveBottom + 0.001 : 0; time <= plan.runtime; time += 0.5) {
      const now = plan.at(time);
      // The GF line in the pressure graph runs through the limit of this moment.
      if (now.lowAt) close(now.gf, now.depth >= now.lowAt ? gfLow : gfHigh + ((gfLow - gfHigh) * now.depth) / now.lowAt);
      if (now.depth >= now.ceiling - 0.06) continue;
      const started = plan.at(plan.leaveBottom);
      assert.ok(plan.above.length && started.depth < started.ceiling && now.depth === started.depth,
        `minute ${time}, ${now.depth} m, ceiling ${now.ceiling} m: ${name}`);
    }
  }
  assert.ok(clean > 400 && broken > 150 && passed > 50, `${clean} clean, ${broken} broken, ${passed} passed a stop`);
});

test('a level above the ceiling is reported', () => {
  const at = (depth) => planDive({ levels: [{ depth: 45, until: 30 }, { depth, until: 40 }], gfLow: 0.2, gfHigh: 0.85 });
  const { firstStop } = planDive({ depth: 45, bottomTime: 30, gfLow: 0.2, gfHigh: 0.85 });
  assert.equal(at(firstStop).above.length, 0);
  const [level] = at(6).above;
  assert.equal(level.depth, 6);
  assert.ok(level.ceiling > 9 && level.ceiling <= firstStop, `ceiling ${level.ceiling}`);
});

test('after going deeper again the ceiling follows the stop that already counted', () => {
  const plan = planDive({ levels: [{ depth: 45, until: 25 }, { depth: 21, until: 30 }, { depth: 30, until: 45 }], gfLow: 0.2, gfHigh: 0.85 });
  assert.equal(plan.firstStop, 12);
  const { ceiling } = plan.at(44.99);
  assert.ok(ceiling > 9 && ceiling < 14, `ceiling ${ceiling}`);
});

test('a level that starts too late ends at the first whole minute after arriving', () => {
  const plan = planDive({ levels: [{ depth: 50, until: 1 }, { depth: 20, until: 2 }] });
  assert.deepEqual(plan.levels.map((l) => l.until), [3, 7]);
});

test('a shallow second level gives more time than staying deep', () => {
  const deep = planDive({ depth: 30, bottomTime: 40 });
  const steps = planDive({ levels: [{ depth: 30, until: 14 }, { depth: 12, until: 40 }] });
  assert.ok(deep.stopMinutes > 20);
  assert.equal(steps.stopMinutes, 0);
  assert.ok(steps.noStopLimit > 60);
});
