/**
 * test_spc_engine.js
 * ==================
 * Unit tests for the Qlik Sense SPC engine. Expected values are derived from
 * the Python `abspc` package so the two implementations stay aligned.
 *
 * Run with: `node tests/test_spc_engine.js` (or `npm test`).
 */
'use strict';

const assert = require('assert');
const engine = require('../shared/spc-engine.js');

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write('  PASS  ' + name + '\n');
  } catch (error) {
    failures.push({ name, error });
    process.stdout.write('  FAIL  ' + name + ': ' + error.message + '\n');
  }
}

function closeTo(actual, expected, tolerance) {
  const tol = tolerance === undefined ? 1e-9 : tolerance;
  assert.ok(
    Math.abs(actual - expected) <= tol,
    'expected ' + actual + ' to be within ' + tol + ' of ' + expected
  );
}

const STABLE = [48, 52, 49, 55, 47, 51, 53, 50, 48, 54, 49, 52, 50, 51, 53];
const stable = (n) => Array.from({ length: n }, (_, i) => (i % 2 ? 12 : 10));
const alternate = (a, b, n) => Array.from({ length: n }, (_, i) => (i % 2 ? b : a));

// ---------------------------------------------------------------------------
// Control limits
// ---------------------------------------------------------------------------

test('XmR limits use the 3/d2 (2.66) multiplier', () => {
  const values = [50, 52, 48, 51, 49];
  const result = engine.calculateControlLimits(values, 'XmR');
  const mean = 50;
  const meanMr = (2 + 4 + 3 + 2) / 4;
  const sigmaMultiplier = 3 / 1.128;
  closeTo(result.mean[0], mean, 1e-12);
  closeTo(result.ucl[0], mean + sigmaMultiplier * meanMr, 1e-12);
  closeTo(result.lcl[0], mean - sigmaMultiplier * meanMr, 1e-12);
  closeTo(result.uwl[0], mean + (2 * sigmaMultiplier / 3) * meanMr, 1e-12);
});

test('XmR sigma comes from the average moving range, not the standard deviation', () => {
  const values = [10, 10, 10, 10, 30, 30, 30, 30];
  const result = engine.calculateControlLimits(values, 'xmr');
  const mean = 20;
  const meanMr = 20 / 7;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (values.length - 1));
  closeTo(result.ucl[0], mean + (3 / 1.128) * meanMr, 1e-12);
  closeTo(result.lcl[0], mean - (3 / 1.128) * meanMr, 1e-12);
  assert.ok(Math.abs(result.ucl[0] - (mean + 3 * sd)) > 20, 'limits must not use the SD');
});

test('"i", "I Chart" and "XmR" all give the I chart', () => {
  const a = engine.calculateControlLimits(STABLE, 'i');
  const b = engine.calculateControlLimits(STABLE, 'XmR');
  assert.deepStrictEqual(a.ucl, b.ucl);
  assert.strictEqual(a.chartType, 'xmr');
  assert.strictEqual(engine.calculateControlLimits(STABLE, 'I Chart').chartType, 'xmr');
  assert.strictEqual(engine.calculateControlLimits(STABLE, 'T chart').chartType, 't');

  const propsUi = require('../shared/props-ui.js');
  const typeFrom = (expression) => propsUi.settingChartType({ chartTypeMode: 'expression', chartTypeExpression: expression });
  assert.strictEqual(typeFrom('XMR'), 'xmr');
  assert.strictEqual(typeFrom('I'), 'i');
  assert.strictEqual(typeFrom('I Chart'), 'i');
  assert.strictEqual(typeFrom('Suggested'), 'auto');
});

test('p chart uses pooled proportion and varying limits', () => {
  const numerators = [10, 12, 8, 15, 9];
  const denominators = [100, 120, 90, 150, 95];
  const result = engine.calculateControlLimits(numerators, 'p', {
    subgroupSizes: denominators
  });
  const pBar = 54 / 555;
  closeTo(result.mean[0], pBar, 1e-12);
  closeTo(result.values[0], 0.1, 1e-12);
  closeTo(result.ucl[0], pBar + 3 * Math.sqrt(pBar * (1 - pBar) / 100), 1e-12);
  assert.ok(result.ucl[0] !== result.ucl[2], 'limits should vary with subgroup size');
  assert.ok(result.lcl.every((v) => v >= 0), 'p chart LCL is clipped at zero');
});

test('p chart accepts pre-computed proportions', () => {
  const proportions = [0.1, 0.12, 0.09, 0.11];
  const denominators = [100, 100, 100, 100];
  const result = engine.calculateControlLimits(proportions, 'p', {
    subgroupSizes: denominators
  });
  closeTo(result.mean[0], 0.105, 1e-12);
  assert.deepStrictEqual(result.values, proportions);
});

test('u chart converts counts to rates', () => {
  const counts = [5, 8, 6, 10];
  const denominators = [100, 120, 90, 150];
  const result = engine.calculateControlLimits(counts, 'u', { subgroupSizes: denominators });
  const uBar = 29 / 460;
  closeTo(result.mean[0], uBar, 1e-12);
  closeTo(result.values[0], 0.05, 1e-12);
  closeTo(result.ucl[0], uBar + 3 * Math.sqrt(uBar / 100), 1e-12);
});

test("p' chart applies Laney's sigma(z) correction", () => {
  const numerators = [120, 180, 130, 200, 140, 190, 125, 205];
  const denominators = [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000];
  const plain = engine.calculateControlLimits(numerators, 'p', {
    subgroupSizes: denominators
  });
  const prime = engine.calculateControlLimits(numerators, 'pprime', {
    subgroupSizes: denominators
  });

  // Same centre line, but overdispersed data widens the limits
  closeTo(prime.mean[0], plain.mean[0], 1e-12);
  assert.ok(prime.ucl[0] > plain.ucl[0], "p' limits should be wider than p");

  const pBar = plain.mean[0];
  const sigma = denominators.map((n) => Math.sqrt((pBar * (1 - pBar)) / n));
  const z = prime.values.map((v, i) => (v - pBar) / sigma[i]);
  let mrSum = 0;
  for (let i = 1; i < z.length; i += 1) { mrSum += Math.abs(z[i] - z[i - 1]); }
  const sigmaZ = mrSum / (z.length - 1) / 1.128;
  closeTo(prime.ucl[0], pBar + 3 * sigma[0] * sigmaZ, 1e-12);
});

test("p' collapses back to p when the data is not overdispersed", () => {
  // Points sitting exactly one binomial sigma apart give sigma(z) = 1 / 1.128 * 1
  const denominators = [500, 500, 500, 500, 500, 500];
  const pBar = 0.2;
  const sigma = Math.sqrt((pBar * (1 - pBar)) / 500);
  const proportions = [0, 1, 0, 1, 0, 1].map((k) => pBar + (k ? 1.128 / 2 : -1.128 / 2) * sigma);
  const plain = engine.calculateControlLimits(proportions, 'p', {
    subgroupSizes: denominators
  });
  const prime = engine.calculateControlLimits(proportions, 'pprime', {
    subgroupSizes: denominators
  });
  closeTo(prime.ucl[0], plain.ucl[0], 1e-9);
});

test("u' chart widens u limits for overdispersed rates", () => {
  const counts = [20, 60, 25, 70, 30, 65, 22, 75];
  const denominators = [500, 500, 500, 500, 500, 500, 500, 500];
  const plain = engine.calculateControlLimits(counts, 'u', { subgroupSizes: denominators });
  const prime = engine.calculateControlLimits(counts, 'uprime', {
    subgroupSizes: denominators
  });
  closeTo(prime.mean[0], plain.mean[0], 1e-12);
  assert.ok(prime.ucl[0] > plain.ucl[0], "u' limits should be wider than u");
  assert.ok(prime.lcl.every((v) => v >= 0), "u' LCL is clipped at zero");
});

test("prime chart aliases are accepted", () => {
  const denominators = [200, 200, 200, 200];
  const opts = { subgroupSizes: denominators };
  assert.strictEqual(
    engine.calculateControlLimits([10, 20, 15, 25], "p'", opts).chartType, 'pprime'
  );
  assert.strictEqual(
    engine.calculateControlLimits([10, 20, 15, 25], 'U-Prime', opts).chartType, 'uprime'
  );
});

test('c chart uses sqrt(c-bar) sigma with a non-negative LCL', () => {
  const counts = [3, 5, 2, 4, 6, 3, 4, 5];
  const result = engine.calculateControlLimits(counts, 'c');
  const cBar = counts.reduce((a, b) => a + b, 0) / counts.length;
  closeTo(result.mean[0], cBar, 1e-12);
  closeTo(result.ucl[0], cBar + 3 * Math.sqrt(cBar), 1e-12);
  assert.ok(result.lcl[0] >= 0);
});

test('t chart back-transforms Nelson limits onto the time scale', () => {
  const times = [12, 30, 8, 45, 22, 18, 60, 15];
  const result = engine.calculateControlLimits(times, 't');
  const transformed = times.map((v) => Math.pow(v, 1 / 3.6));
  const meanT = transformed.reduce((a, b) => a + b, 0) / transformed.length;
  closeTo(result.mean[0], Math.pow(meanT, 3.6), 1e-9);
  assert.ok(result.ucl[0] > result.mean[0]);
  assert.ok(result.lcl[0] >= 0);
});

test('t chart limits and zone C come from the moving range of transformed times', () => {
  const times = [5, 12, 8, 20, 3, 15, 9, 11, 7, 14, 6, 10, 13, 4, 9, 120];
  const result = engine.calculateControlLimits(times, 't');
  const y = times.map((v) => Math.pow(v, 1 / 3.6));
  const meanY = y.reduce((a, b) => a + b, 0) / y.length;
  let mr = 0;
  for (let i = 1; i < y.length; i++) { mr += Math.abs(y[i] - y[i - 1]); }
  mr /= y.length - 1;
  closeTo(result.ucl[0], Math.pow(meanY + (3 / 1.128) * mr, 3.6), 1e-9);
  closeTo(result.uzc[0], Math.pow(meanY + (1 / 1.128) * mr, 3.6), 1e-9);
  closeTo(result.lzc[0], Math.pow(meanY - (1 / 1.128) * mr, 3.6), 1e-9);

  // A long gap between incidents is an improvement when higher is better
  const analysis = engine.analyse(times, { chartType: 't', improvementDirection: 'high' });
  assert.strictEqual(analysis.signals.rule1[times.length - 1], true);
  assert.strictEqual(analysis.variation, 'improvement_high');
  assert.ok(engine.analyse([0, 4, 7, 2, 9, 5], { chartType: 't' }).lcl.every((v) => v >= 0));
  assert.throws(() => engine.calculateControlLimits([3, -1, 4], 't'), /must be >= 0/);
});

test('g chart uses the geometric standard deviation', () => {
  const opportunities = [10, 25, 5, 40, 15];
  const result = engine.calculateControlLimits(opportunities, 'g');
  const gBar = 19;
  closeTo(result.mean[0], gBar, 1e-12);
  closeTo(result.ucl[0], gBar + 3 * Math.sqrt(gBar * (gBar + 1)), 1e-12);
  closeTo(result.lcl[0], 0, 1e-12);
});

test('run chart centres on the median and has no limits', () => {
  const result = engine.calculateControlLimits([5, 1, 3, 9, 7], 'run');
  closeTo(result.mean[0], 5, 1e-12);
  assert.strictEqual(result.ucl, undefined);
});

test('unsupported chart types raise an error', () => {
  assert.throws(() => engine.calculateControlLimits([1, 2, 3], 'z'), /Unsupported chartType/);
});

test('p and u charts require valid denominators', () => {
  assert.throws(() => engine.calculateControlLimits([1, 2, 3], 'p'), /denominator/);
  assert.throws(
    () => engine.calculateControlLimits([1, 2], 'u', { subgroupSizes: [10, 0] }),
    /must be > 0/
  );
});

// ---------------------------------------------------------------------------
// Special-cause rules
// ---------------------------------------------------------------------------

test('rule 1 flags a point outside the control limits', () => {
  const values = STABLE.concat([120]);
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  assert.strictEqual(signals.rule1[values.length - 1], true);
  assert.strictEqual(signals.rule1[0], false);
});

test('rule 2 flags eight consecutive points above the mean', () => {
  const values = [10, 10, 10, 10, 10, 10, 10, 10, 20, 20, 20, 20, 20, 20, 20, 20];
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  assert.strictEqual(signals.rule2.filter(Boolean).length, 16);
});

test('rule 3 flags eight consecutively increasing points', () => {
  const values = [10, 11, 12, 13, 14, 15, 16, 17, 14, 13, 12, 11];
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  assert.strictEqual(signals.rule3.slice(0, 8).every(Boolean), true);
  assert.strictEqual(signals.rule3[11], false);
});

test('rule 3 ignores a seven-point trend by default', () => {
  const values = [10, 11, 12, 13, 14, 15, 16, 12, 12, 12, 12, 12];
  const signals = engine.detectSpecialCauses(engine.calculateControlLimits(values, 'xmr'));
  assert.strictEqual(signals.rule3.some(Boolean), false);
});

test('one shiftPoints value drives the shift rule, the trend rule and run charts', () => {
  const trend = [10, 11, 12, 13, 14, 15, 12, 12, 12, 12];
  const shift = [5, 5, 5, 5, 20, 20, 20, 20, 20, 20];
  const xmrTrend = engine.analyse(trend, { chartType: 'xmr', shiftPoints: 6 });
  const xmrShift = engine.analyse(shift, { chartType: 'xmr', shiftPoints: 6 });
  assert.ok(xmrTrend.signals.rule3.slice(0, 6).every(Boolean));
  assert.ok(xmrShift.signals.rule2.slice(4).every(Boolean));
  assert.strictEqual(engine.analyse(trend, { chartType: 'xmr' }).signals.rule3.some(Boolean), false);
  assert.ok(engine.analyse(trend, { chartType: 'run', shiftPoints: '6' }).signals.rule3[0]);
  assert.strictEqual(xmrTrend.shiftPoints, 6);
  // Objects saved before shiftPoints existed pass minPhaseLength
  assert.strictEqual(engine.analyse(trend, { chartType: 'xmr', minPhaseLength: 6 }).shiftPoints, 6);
  assert.throws(() => engine.analyse(trend, { chartType: 'xmr', shiftPoints: 1 }), /shiftPoints/);
});

test('rule 4 counts points beyond 2 sigma, including beyond the limits', () => {
  const result = {
    values: [9.5, 10.9, 10.85, 10.2, 9.8],
    mean: [10, 10, 10, 10, 10],
    ucl: [11, 11, 11, 11, 11],
    lcl: [9, 9, 9, 9, 9],
    uwl: [10.67, 10.67, 10.67, 10.67, 10.67],
    lwl: [9.33, 9.33, 9.33, 9.33, 9.33]
  };
  const signals = engine.detectSpecialCauses(result);
  assert.strictEqual(signals.rule4[1], true);
  assert.strictEqual(signals.rule4[2], true);
  assert.strictEqual(signals.rule4[0], false);

  // As in the MDC tool, a point beyond the limit counts towards 2-of-3
  const beyond = engine.detectSpecialCauses(Object.assign({}, result, {
    values: [9.5, 10.8, 11.5, 10.2, 9.8]
  }));
  assert.deepStrictEqual(beyond.rule4, [false, true, true, false, false]);

  // and a point on the centre line counts as below it
  const onMean = engine.detectSpecialCauses(Object.assign({}, result, {
    values: [9.2, 10, 9.25, 10.2, 10.1]
  }));
  assert.deepStrictEqual(onMean.rule4, [true, false, true, false, false]);
});

test('shift and trend runs restart at each rebase', () => {
  const flat = (value, n) => Array(n).fill(value);
  const limits = (n) => ({
    mean: flat(10, n), ucl: flat(30, n), lcl: flat(-10, n), uwl: flat(23, n), lwl: flat(-3, n)
  });
  const shift = Object.assign(limits(16), {
    values: [9, 9, 9, 9, 11, 11, 11, 11, 11, 11, 11, 11, 9, 9, 9, 9]
  });
  assert.ok(engine.detectSpecialCauses(shift).rule2.slice(4, 12).every(Boolean));
  shift.rebasePhase = flat(0, 8).concat(flat(1, 8));
  assert.ok(!engine.detectSpecialCauses(shift).rule2.some(Boolean));

  const trend = Object.assign(limits(16), {
    values: Array.from({ length: 16 }, (_, i) => i + 1),
    rebasePhase: flat(0, 6).concat(flat(1, 10))
  });
  const signals = engine.detectSpecialCauses(trend);
  assert.ok(!signals.rule3.slice(0, 6).some(Boolean));
  assert.ok(signals.rule3.slice(6).every(Boolean));
});

test('run chart signals use shift and trend only', () => {
  const values = [1, 2, 1, 2, 1, 2, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12];
  const result = engine.calculateControlLimits(values, 'run');
  const signals = engine.detectRunChartSignals(result);
  assert.ok(signals.runSignal.some(Boolean));
  assert.strictEqual(signals.rule1.some(Boolean), false);
});

// ---------------------------------------------------------------------------
// Colours, variation and assurance
// ---------------------------------------------------------------------------

test('common-cause points are grey', () => {
  const result = engine.calculateControlLimits(STABLE, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  const colours = engine.determinePointColours(result, signals, 'high', null);
  assert.ok(colours.every((c) => c === engine.POINT_COLOURS.COMMON_CAUSE));
});

test('a high outlier is improvement when higher is better and concern otherwise', () => {
  const values = STABLE.concat([120]);
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  const high = engine.determinePointColours(result, signals, 'high', null);
  const low = engine.determinePointColours(result, signals, 'low', null);
  assert.strictEqual(high[values.length - 1], engine.POINT_COLOURS.IMPROVEMENT);
  assert.strictEqual(low[values.length - 1], engine.POINT_COLOURS.CONCERN);
});

test('a falling trend inside a high shift is a concern when higher is better', () => {
  const values = [50, 51, 49, 50, 52, 48, 50, 51, 49, 50,
    60, 66, 65, 64, 63, 62, 61, 60.5, 60.2, 50];
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  const colours = engine.determinePointColours(result, signals, 'high');
  for (let i = 12; i < 19; i++) {
    assert.ok(signals.rule2[i] && signals.rule3[i], 'point ' + i + ' is in both a shift and a trend');
    if (!signals.rule1[i]) {
      assert.strictEqual(colours[i], engine.POINT_COLOURS.CONCERN, 'point ' + i);
    }
  }
});

test('the variation icon agrees with the colour of a falling trend above the mean', () => {
  const values = [50, 51, 49, 50, 52, 48, 50, 51, 49, 50,
    60, 66, 65, 64, 63, 62, 61, 60.5, 60.2];
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  const last = values.length - 1;
  assert.ok(signals.rule3[last] && !signals.rule1[last] && values[last] > result.mean[last]);
  assert.strictEqual(engine.determinePointColours(result, signals, 'high')[last], engine.POINT_COLOURS.CONCERN);
  assert.strictEqual(engine.determineVariationType(result, signals, 'high'), 'concern_low');
  assert.strictEqual(engine.determineVariationType(result, signals, 'low'), 'improvement_low');
});

test('a trend outranks a point outside the limits, as in the MDC tool', () => {
  const values = [50, 52, 50, 52, 50, 52, 50, 52, 50, 52, 50, 52, 50, 52, 50, 52, 50, 52, 50, 52,
    70, 68, 66, 64, 62, 60, 58, 56];
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  assert.ok(signals.rule1[20] && signals.rule3[20]);
  const colours = engine.determinePointColours(result, signals, 'low');
  colours.slice(20).forEach((c, i) => assert.strictEqual(c, engine.POINT_COLOURS.IMPROVEMENT, 'point ' + (20 + i)));
});

test('a point shared by a rising and a falling trend is an improvement', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1];
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  assert.ok(signals.trendUp[7] && signals.trendDown[7]);
  ['high', 'low'].forEach((direction) => {
    assert.strictEqual(
      engine.determinePointColours(result, signals, direction)[7], engine.POINT_COLOURS.IMPROVEMENT
    );
  });
});

test('a target never changes a point\'s colour', () => {
  const values = alternate(50, 52, 16).concat(alternate(46, 47, 10));
  const analysis = engine.analyse(values, { chartType: 'xmr', improvementDirection: 'high', target: 45 });
  analysis.colours.slice(16).forEach((c) => assert.strictEqual(c, engine.POINT_COLOURS.CONCERN));
  assert.strictEqual(analysis.variation, 'concern_low');
});

test('analyse reports when a p/u denominator is assumed', () => {
  const values = [0.74, 0.76, 0.73, 0.75, 0.77, 0.72, 0.74, 0.76, 0.75, 0.73,
    0.74, 0.76, 0.75, 0.74, 0.73, 0.75];
  assert.strictEqual(engine.analyse(values, { chartType: 'p' }).assumedDenominator, 100);
  assert.strictEqual(engine.analyse(values, { chartType: 'u' }).assumedDenominator, 1);
  const sizes = values.map(() => 5000);
  assert.strictEqual(
    engine.analyse(values, { chartType: 'p', subgroupSizes: sizes }).assumedDenominator, null
  );
  assert.strictEqual(engine.analyse(values, { chartType: 'xmr' }).assumedDenominator, null);
});

test('the variation icon follows the latest point', () => {
  const values = STABLE.concat([120]);
  const result = engine.calculateControlLimits(values, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  assert.strictEqual(engine.determineVariationType(result, signals, 'high'), 'improvement_high');
  assert.strictEqual(engine.determineVariationType(result, signals, 'low'), 'concern_high');

  // An earlier special cause does not set the icon once the latest point is common cause
  const settled = alternate(48, 52, 20).concat([58, 66, 50, 49]);
  const analysis = engine.analyse(settled, { chartType: 'xmr', improvementDirection: 'high' });
  assert.ok(analysis.signals.rule1[21]);
  assert.strictEqual(analysis.variation, 'common_cause');
});

test('stable data is classified as common cause', () => {
  const result = engine.calculateControlLimits(STABLE, 'xmr');
  const signals = engine.detectSpecialCauses(result);
  assert.strictEqual(engine.determineVariationType(result, signals, 'high'), 'common_cause');
});

test('assurance compares the target against the latest limits', () => {
  const result = engine.calculateControlLimits(STABLE, 'xmr');
  const lcl = result.lcl[0];
  const ucl = result.ucl[0];
  assert.strictEqual(engine.determineAssuranceType(result, lcl - 1, 'high'), 'pass');
  assert.strictEqual(engine.determineAssuranceType(result, ucl + 1, 'high'), 'fail');
  assert.strictEqual(engine.determineAssuranceType(result, 50, 'high'), 'hit_or_miss');
  assert.strictEqual(engine.determineAssuranceType(result, ucl + 1, 'low'), 'pass');
  assert.strictEqual(engine.determineAssuranceType(result, null, 'high'), 'no_target');
});

// ---------------------------------------------------------------------------
// Rebasing (Stable Shift Algorithm)
// ---------------------------------------------------------------------------

test('rebasing is rejected for run charts and invalid options', () => {
  assert.throws(() => engine.rebaseControlLimits(STABLE, 'run'), /not supported/);
  assert.throws(() => engine.rebaseControlLimits(STABLE, 'xmr', { periodMin: 1 }), /periodMin/);
  assert.throws(() => engine.rebaseControlLimits(STABLE, 'xmr', { baselineLength: 1 }), /baselineLength/);
});

test('the baseline sets the first limits and accepts Qlik text values', () => {
  const values = stable(15).concat(alternate(30, 32, 30));
  const withBaseline = engine.analyse(values, { chartType: 'xmr', autoRebase: true, baseline: '15' });
  assert.strictEqual(withBaseline.rebasePhase[14], 0);
  assert.strictEqual(withBaseline.rebasePhase[15], 1);
  closeTo(withBaseline.mean[0], (8 * 10 + 7 * 12) / 15, 1e-12);
  // Without a baseline the first limits take periodMin (21) points, shifted ones included
  const byDefault = engine.analyse(values, { chartType: 'xmr', autoRebase: true });
  assert.strictEqual(byDefault.rebasePhase[15], 0);
  assert.throws(
    () => engine.analyse(values, { chartType: 'xmr', autoRebase: true, baseline: '1' }), /baselineLength/
  );
});
test('stable shift: a sustained shift re-establishes limits from its own period', () => {
  const values = stable(21).concat(alternate(30, 32, 30));
  const result = engine.rebaseControlLimits(values, 'xmr');
  assert.strictEqual(result.rebasePhase[20], 0);
  assert.strictEqual(result.rebasePhase[21], 1);
  assert.ok(result.calcPeriod.slice(0, 42).every(Boolean));
  assert.ok(!result.calcPeriod.slice(42).some(Boolean));
  closeTo(result.ucl[values.length - 1], result.ucl[21], 1e-12);
  const last = values.length - 1;
  closeTo(result.uzc[last], result.mean[last] + (result.ucl[last] - result.mean[last]) / 3, 1e-9);
});

test('stable shift: earlier limits never change as data is added', () => {
  const values = stable(21).concat(alternate(30, 32, 30));
  const before = engine.rebaseControlLimits(values, 'xmr');
  const after = engine.rebaseControlLimits(values.concat([31, 33, 30]), 'xmr');
  values.forEach((_, i) => closeTo(after.ucl[i], before.ucl[i], 1e-12));
});

test('stable shift: a shift that reverts is rejected', () => {
  const values = stable(21).concat(Array(10).fill(30), stable(30));
  const result = engine.rebaseControlLimits(values, 'xmr');
  assert.ok(result.rebasePhase.every((p) => p === 0));
  assert.ok(result.rebaseLog.some((entry) => /rejected/.test(entry)));
});

test('stable shift: waits while the final run could still revert, then accepts', () => {
  const values = stable(21).concat(Array(14).fill(30), stable(7));
  const waiting = engine.rebaseControlLimits(values, 'xmr');
  assert.ok(waiting.rebasePhase.every((p) => p === 0));
  assert.ok(waiting.rebaseLog.some((entry) => /Waiting/.test(entry)));
  const confirmed = engine.rebaseControlLimits(values.concat([30]), 'xmr');
  assert.strictEqual(confirmed.rebasePhase[21], 1);
});

test('stable shift: short series keep one set of limits from all points', () => {
  const result = engine.rebaseControlLimits(STABLE, 'xmr');
  const plain = engine.calculateControlLimits(STABLE, 'xmr');
  assert.ok(result.calcPeriod.every(Boolean));
  closeTo(result.ucl[0], plain.ucl[0], 1e-12);
});

test('stable shift: p chart limits follow each point\'s own denominator', () => {
  const sizes = alternate(100, 200, 60);
  const counts = alternate(10, 22, 22).concat(alternate(30, 64, 38));
  const result = engine.rebaseControlLimits(counts, 'p', { subgroupSizes: sizes, periodMin: 21 });
  const last = counts.length - 1;
  assert.ok(result.rebasePhase[last] >= 1);
  const centre = result.mean[last];
  closeTo(result.ucl[last], centre + 3 * Math.sqrt(centre * (1 - centre) / sizes[last]), 1e-12);
  assert.ok(result.values.every((v) => v <= 1));
});

test('stable shift: periodMin accepts Qlik text values', () => {
  const values = stable(24).concat(alternate(30, 32, 30));
  const result = engine.rebaseControlLimits(values, 'xmr', { periodMin: '24' });
  assert.strictEqual(result.rebasePhase[24], 1);
  assert.ok(result.calcPeriod.slice(0, 24).every(Boolean));
});

test('analyse uses the stable shift method when auto-rebasing', () => {
  const values = stable(21).concat(alternate(30, 32, 30));
  const analysis = engine.analyse(values, { chartType: 'xmr', autoRebase: true });
  assert.strictEqual(analysis.rebasePhase[21], 1);
  assert.strictEqual(analysis.calcPeriod[values.length - 1], false);
});

test('shiftPoints is also the stable shift threshold', () => {
  const values = stable(21).concat(Array(10).fill(30), stable(30));
  const byDefault = engine.analyse(values, { chartType: 'xmr', autoRebase: true });
  assert.ok(byDefault.rebaseLog.some((entry) => /rejected/.test(entry)));
  const longer = engine.analyse(values, { chartType: 'xmr', autoRebase: true, shiftPoints: 11 });
  assert.ok(!longer.rebaseLog.some((entry) => /rejected/.test(entry)));
  assert.ok(longer.rebaseLog.some((entry) => /No further shift/.test(entry)));
});

// ---------------------------------------------------------------------------
// Auto-detection & high-level analysis
// ---------------------------------------------------------------------------

test('chart type detection recognises proportions, counts and continuous data', () => {
  assert.strictEqual(engine.detectChartType([0.1, 0.2, 0.15]).chartType, 'p');
  assert.strictEqual(engine.detectChartType([3, 4, 2, 5]).chartType, 'c');
  assert.strictEqual(engine.detectChartType([48.2, 52.7, -3]).chartType, 'xmr');
  assert.strictEqual(engine.detectChartType([5, 8, 6], true).chartType, 'u');
});

test('analyse returns a complete NHS MDC result set', () => {
  const analysis = engine.analyse(STABLE.concat([120]), {
    chartType: 'xmr',
    improvementDirection: 'high',
    target: 30
  });
  assert.strictEqual(analysis.chartType, 'xmr');
  assert.strictEqual(analysis.values.length, 16);
  assert.strictEqual(analysis.colours.length, 16);
  assert.strictEqual(analysis.variation, 'improvement_high');
  assert.strictEqual(analysis.assurance, 'pass');
  assert.strictEqual(analysis.rulesTriggered.R1, 1);
  assert.strictEqual(analysis.hasEnoughData, true);
  assert.strictEqual(analysis.latestValue, 120);
});

test('analyse flags series that are too short for reliable SPC', () => {
  const analysis = engine.analyse([1, 2, 3, 4], { chartType: 'xmr' });
  assert.strictEqual(analysis.hasEnoughData, false);
  assert.strictEqual(analysis.pointCount, 4);
});

test('analyse defaults denominators when p/u charts are chosen without one', () => {
  const analysis = engine.analyse([0.1, 0.12, 0.09, 0.11], { chartType: 'p' });
  assert.ok(analysis.ucl[0] > analysis.mean[0]);
});

test('analyse rejects empty data', () => {
  assert.throws(() => engine.analyse([]), /No data available/);
});

// ---------------------------------------------------------------------------
// Zone C, plain SPC charts and MDC compliance
// ---------------------------------------------------------------------------

test('control limits expose the 1-sigma zone C boundaries', () => {
  const result = engine.calculateControlLimits(STABLE, 'xmr');
  closeTo(result.uzc[0], result.mean[0] + (result.ucl[0] - result.mean[0]) / 3, 1e-12);
  closeTo(result.lzc[0], result.mean[0] - (result.mean[0] - result.lcl[0]) / 3, 1e-12);
});

test('zone C is clipped at zero for count charts and absent for run charts', () => {
  const counts = engine.calculateControlLimits([1, 0, 2, 1, 0, 1], 'c');
  assert.ok(counts.lzc.every((v) => v >= 0));
  const run = engine.calculateControlLimits(STABLE, 'run');
  assert.strictEqual(run.uzc, undefined);
});

test('rebasing keeps the zone C boundaries per phase', () => {
  const values = stable(21).concat(alternate(30, 32, 30));
  const result = engine.rebaseControlLimits(values, 'xmr');
  const last = values.length - 1;
  closeTo(result.uzc[last], result.mean[last] + (result.ucl[last] - result.mean[last]) / 3, 1e-9);
  assert.notStrictEqual(result.uzc[0], result.uzc[last]);
});

test('no improvement direction gives a plain SPC chart with neutral colours', () => {
  const analysis = engine.analyse(STABLE.concat([120]), {
    chartType: 'xmr',
    improvementDirection: 'none'
  });
  assert.strictEqual(analysis.improvementDirection, null);
  assert.strictEqual(analysis.isMdc, false);
  assert.strictEqual(analysis.variation, 'neither_high');
  assert.strictEqual(analysis.assurance, 'no_target');
  // The astronomical point is still detected, but coloured neutrally
  assert.strictEqual(analysis.rulesTriggered.R1, 1);
  analysis.colours.forEach((colour, index) => {
    assert.strictEqual(
      colour,
      analysis.signals.specialCause[index]
        ? engine.POINT_COLOURS.SPECIAL_CAUSE
        : engine.POINT_COLOURS.COMMON_CAUSE_PLAIN
    );
  });
});

test('a plain SPC chart ignores a target for assurance', () => {
  const analysis = engine.analyse(STABLE, {
    chartType: 'xmr',
    improvementDirection: null,
    target: 30
  });
  assert.strictEqual(analysis.assurance, 'no_target');
  assert.strictEqual(analysis.mdcCompliance.compliant, false);
  assert.ok(analysis.mdcCompliance.reasons.indexOf('No improvement direction set') !== -1);
});

test('MDC compliance needs a direction, control limits and 15 points', () => {
  const compliant = engine.analyse(STABLE, { chartType: 'xmr' });
  assert.strictEqual(compliant.mdcCompliance.compliant, true);
  assert.deepStrictEqual(compliant.mdcCompliance.reasons, []);

  const tooShort = engine.analyse(STABLE.slice(0, 6), { chartType: 'xmr' });
  assert.strictEqual(tooShort.mdcCompliance.compliant, false);
  assert.ok(/Fewer than 15 data points/.test(tooShort.mdcCompliance.reasons.join(' ')));

  const runChart = engine.analyse(STABLE, { chartType: 'run' });
  assert.strictEqual(runChart.mdcCompliance.compliant, false);
  assert.ok(runChart.mdcCompliance.reasons.indexOf('No process control limits') !== -1);
});

test('rows with a null time period are left off the chart', () => {
  const qlikData = require('../shared/qlik-data.js');
  const rows = [
    [{ qText: '01/09/2026', qElemNumber: 0 }, { qNum: 4005 }],
    [{ qText: '08/09/2026', qElemNumber: 1 }, { qNum: 4075 }],
    [{ qText: '-', qElemNumber: -2, qIsNull: true }, { qNum: 841 }]
  ];
  const series = qlikData.toSeries(rows, { labelIndex: 0, valueIndex: 1 });
  assert.deepStrictEqual(series.values, [4005, 4075]);
  assert.deepStrictEqual(series.labels, ['01/09/2026', '08/09/2026']);
});

test('a t-chart is built from the number of events in each period', () => {
  const qlikData = require('../shared/qlik-data.js');
  const rows = [
    [{ qText: '01/03/2026', qNum: 46082, qElemNumber: 0 }, { qNum: 1 }],
    [{ qText: '02/03/2026', qNum: 46083, qElemNumber: 1 }, { qNum: 0 }],
    [{ qText: '05/03/2026', qNum: 46086, qElemNumber: 2 }, { qNum: 2 }],
    [{ qText: '15/03/2026', qNum: 46096, qElemNumber: 3 }, { qNum: 1 }]
  ];
  const spec = { labelIndex: 0, valueIndex: 1 };
  const events = qlikData.toEventIntervals(qlikData.toSeries(rows, spec));
  assert.deepStrictEqual(events.values, [4, 0, 10]);
  assert.deepStrictEqual(events.labels, ['05/03/2026', '05/03/2026', '15/03/2026']);
  assert.deepStrictEqual(events.elemNumbers, [2, 2, 3]);
  assert.strictEqual(events.unit, 'days');

  // Without a date the gaps are counted in periods
  const weeks = rows.map(([period, count]) => [{ qText: 'Week ' + period.qElemNumber, qElemNumber: period.qElemNumber }, count]);
  const byPeriod = qlikData.toEventIntervals(qlikData.toSeries(weeks, spec));
  assert.deepStrictEqual(byPeriod.values, [2, 0, 1]);
  assert.strictEqual(byPeriod.unit, 'periods');

  const rate = [[{ qText: '01/03/2026', qNum: 46082, qElemNumber: 0 }, { qNum: 1.5 }]];
  assert.throws(() => qlikData.toEventIntervals(qlikData.toSeries(rate, spec)), /whole number/);
});

process.stdout.write('\n' + passed + ' passed, ' + failures.length + ' failed\n');
if (failures.length) {
  process.exit(1);
}
