/**
 * spc-engine.js
 * =============
 * NHS Making Data Count (MDC) Statistical Process Control calculations for
 * Qlik Sense (client-managed / on-premise) extensions.
 *
 * This is a faithful JavaScript port of the Python `abspc` package
 * (`abspc/spc.py`) so that Qlik charts, the Python package and the Looker
 * visuals all produce identical control limits and special-cause flags.
 *
 * Supported chart types: I chart ("xmr", alias "i"), p, u, c, t, g, run.
 *
 * The module is written as a UMD wrapper so it can be loaded by RequireJS
 * inside Qlik Sense (`define(["./lib/spc-engine"], ...)`) and by Node.js for
 * the unit tests. It has no external dependencies.
 */
(function (root, factory) {
  'use strict';
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.NhsMdcSpcEngine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // -------------------------------------------------------------------------
  // NHS colour constants (aligned with abspc/spc.py)
  // -------------------------------------------------------------------------
  var NHS_COLOURS = {
    BLUE: '#005EB8',
    DARK_BLUE: '#003087',
    ORANGE: '#ED8B00',
    GREY: '#768692',
    WARM_YELLOW: '#FFB81C',
    LIGHT_BLUE: '#41B6E6',
    PALE_GREY: '#E8EDEE',
    GREEN: '#009639',
    PURPLE: '#6424E2',
    LIGHT_GREY: '#A2ADB5'
  };

  var POINT_COLOURS = {
    COMMON_CAUSE: NHS_COLOURS.GREY,
    IMPROVEMENT: NHS_COLOURS.BLUE,
    CONCERN: NHS_COLOURS.ORANGE,
    // Neutral colour for special-cause points on a plain SPC chart, i.e. one
    // with no improvement direction and therefore no MDC colour scheme
    SPECIAL_CAUSE: NHS_COLOURS.PURPLE,
    COMMON_CAUSE_PLAIN: NHS_COLOURS.LIGHT_GREY
  };

  // Minimum number of data points recommended for reliable SPC analysis
  var SPC_MIN_DATA_POINTS = 15;

  // Run length for both the shift rule and the trend rule
  var DEFAULT_SHIFT_POINTS = 8;

  var SUPPORTED_CHART_TYPES = ['xmr', 'p', 'pprime', 'u', 'uprime', 'c', 't', 'g', 'run'];

  // Spellings a user might reasonably type into a Qlik expression
  var CHART_TYPE_ALIASES = {
    i: 'xmr',
    "p'": 'pprime',
    'p-prime': 'pprime',
    'p_prime': 'pprime',
    "u'": 'uprime',
    'u-prime': 'uprime',
    'u_prime': 'uprime'
  };

  // Charts whose limits are derived from a denominator per data point
  var DENOMINATOR_CHART_TYPES = ['p', 'pprime', 'u', 'uprime'];

  // XmR / t chart constants: 3 / d2 with d2 = 1.128 (subgroup size of 2)
  var D2 = 1.128;
  var SIGMA_MULTIPLIER = 3.0 / D2;                    // ~2.66
  var WARN_MULTIPLIER = 2.0 * SIGMA_MULTIPLIER / 3.0; // ~1.77
  var T_CHART_POWER = 3.6;                            // Nelson transformation

  // -------------------------------------------------------------------------
  // Small numeric helpers (NaN tolerant, mirroring numpy's nan* functions)
  // -------------------------------------------------------------------------

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function validValues(values) {
    var out = [];
    for (var i = 0; i < values.length; i++) {
      if (isNum(values[i])) { out.push(values[i]); }
    }
    return out;
  }

  function nanMean(values) {
    var valid = validValues(values);
    if (!valid.length) { return NaN; }
    var sum = 0;
    for (var i = 0; i < valid.length; i++) { sum += valid[i]; }
    return sum / valid.length;
  }

  function nanSum(values) {
    var valid = validValues(values);
    var sum = 0;
    for (var i = 0; i < valid.length; i++) { sum += valid[i]; }
    return sum;
  }

  function nanMedian(values) {
    var valid = validValues(values).sort(function (a, b) { return a - b; });
    if (!valid.length) { return NaN; }
    var mid = Math.floor(valid.length / 2);
    return valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
  }

  function movingRanges(values) {
    var out = [];
    for (var i = 1; i < values.length; i++) {
      out.push(Math.abs(values[i] - values[i - 1]));
    }
    return out;
  }

  function filled(length, value) {
    var out = new Array(length);
    for (var i = 0; i < length; i++) { out[i] = value; }
    return out;
  }

  function normaliseChartType(chartType) {
    // "I Chart", "t chart" etc. name the same types as "i" and "t"
    var key = (chartType === null || chartType === undefined ? '' : chartType)
      .toString().trim().toLowerCase().replace(/[\s_-]*chart$/, '');
    if (Object.prototype.hasOwnProperty.call(CHART_TYPE_ALIASES, key)) {
      key = CHART_TYPE_ALIASES[key];
    }
    if (SUPPORTED_CHART_TYPES.indexOf(key) === -1) {
      throw new Error(
        "Unsupported chartType '" + chartType + "'. Must be one of: " +
        SUPPORTED_CHART_TYPES.join(', ')
      );
    }
    return key;
  }

  /**
   * Normalise the improvement direction. Anything that is not "high" or "low"
   * — including an empty value or the explicit "none" — means no improvement
   * direction has been declared, so the chart is a plain SPC chart rather
   * than a Making Data Count chart. Returns `null` in that case.
   */
  function normaliseDirection(direction) {
    var key = (direction === null || direction === undefined ? '' : direction)
      .toString().trim().toLowerCase();
    if (key === 'high' || key === 'low') { return key; }
    return null;
  }

  function clipLower(values, minimum) {
    return values.map(function (v) {
      return isNum(v) ? Math.max(v, minimum) : v;
    });
  }

  // -------------------------------------------------------------------------
  // Chart-specific limit calculations
  // -------------------------------------------------------------------------

  function calcXmr(values) {
    var meanVal = nanMean(values);
    var meanMr = nanMean(movingRanges(values));
    if (!isNum(meanMr)) { meanMr = 0; }
    var n = values.length;
    return {
      values: values.slice(),
      mean: filled(n, meanVal),
      ucl: filled(n, meanVal + SIGMA_MULTIPLIER * meanMr),
      lcl: filled(n, meanVal - SIGMA_MULTIPLIER * meanMr),
      uwl: filled(n, meanVal + WARN_MULTIPLIER * meanMr),
      lwl: filled(n, meanVal - WARN_MULTIPLIER * meanMr)
    };
  }

  /**
   * Centre line and per-point binomial sigma for p / p-prime charts. `values`
   * may already be proportions, or raw numerator counts (auto-detected exactly
   * as in Python: any value > 1 implies counts).
   */
  function proportionStats(values, subgroupSizes) {
    var proportions;
    var pBar;
    var isCount = values.some(function (v) { return isNum(v) && v > 1.0; });

    if (isCount) {
      proportions = values.map(function (v, i) { return v / subgroupSizes[i]; });
      pBar = nanSum(values) / nanSum(subgroupSizes);
    } else {
      proportions = values.slice();
      pBar = nanSum(values.map(function (v, i) { return v * subgroupSizes[i]; })) /
        nanSum(subgroupSizes);
    }

    return {
      series: proportions,
      centre: pBar,
      sigma: subgroupSizes.map(function (size) {
        return Math.sqrt(pBar * (1 - pBar) / size);
      })
    };
  }

  /**
   * Centre line and per-point Poisson sigma for u / u-prime charts. `values`
   * may be per-unit rates, or raw counts (auto-detected as whole numbers,
   * mirroring the Python integer-dtype check).
   */
  function rateStats(values, subgroupSizes) {
    var isCount = validValues(values).every(function (v) { return v % 1 === 0; });
    var rates, uBar;

    if (isCount) {
      rates = values.map(function (v, i) { return v / subgroupSizes[i]; });
      uBar = nanSum(values) / nanSum(subgroupSizes);
    } else {
      rates = values.slice();
      uBar = nanSum(values.map(function (v, i) { return v * subgroupSizes[i]; })) /
        nanSum(subgroupSizes);
    }

    return {
      series: rates,
      centre: uBar,
      sigma: subgroupSizes.map(function (size) { return Math.sqrt(uBar / size); })
    };
  }

  /**
   * Laney's sigma(z): how far the observed point-to-point variation exceeds
   * what the binomial / Poisson model alone predicts. Returns 1 when the data
   * matches the model, so a p-prime chart collapses back to a plain p chart.
   */
  function laneySigmaZ(stats) {
    var z = stats.series.map(function (v, i) {
      return isNum(v) && stats.sigma[i] > 0 ? (v - stats.centre) / stats.sigma[i] : NaN;
    });
    var meanMr = nanMean(movingRanges(z));
    return isNum(meanMr) && meanMr > 0 ? Math.max(meanMr / D2, 1.0) : 1.0;
  }

  function attributeLimits(stats, sigmaZ) {
    var n = stats.series.length;
    var ucl = [], lcl = [], uwl = [], lwl = [];
    for (var i = 0; i < n; i++) {
      var sigmaI = stats.sigma[i] * sigmaZ;
      ucl.push(stats.centre + 3 * sigmaI);
      lcl.push(stats.centre - 3 * sigmaI);
      uwl.push(stats.centre + 2 * sigmaI);
      lwl.push(stats.centre - 2 * sigmaI);
    }
    return {
      values: stats.series,
      mean: filled(n, stats.centre),
      ucl: ucl,
      lcl: lcl,
      uwl: uwl,
      lwl: lwl
    };
  }

  function calcP(values, subgroupSizes) {
    return attributeLimits(proportionStats(values, subgroupSizes), 1.0);
  }

  function calcU(values, subgroupSizes) {
    return attributeLimits(rateStats(values, subgroupSizes), 1.0);
  }

  function calcPPrime(values, subgroupSizes) {
    var stats = proportionStats(values, subgroupSizes);
    return attributeLimits(stats, laneySigmaZ(stats));
  }

  function calcUPrime(values, subgroupSizes) {
    var stats = rateStats(values, subgroupSizes);
    return attributeLimits(stats, laneySigmaZ(stats));
  }

  function calcC(values) {
    var cBar = nanMean(values);
    var sigma = Math.sqrt(cBar);
    var n = values.length;
    return {
      values: values.slice(),
      mean: filled(n, cBar),
      ucl: filled(n, cBar + 3 * sigma),
      lcl: filled(n, cBar - 3 * sigma),
      uwl: filled(n, cBar + 2 * sigma),
      lwl: filled(n, cBar - 2 * sigma)
    };
  }

  function calcT(values) {
    if (values.some(function (v) { return isNum(v) && v < 0; })) {
      throw new Error('t-chart values represent times between events and must be >= 0');
    }
    var transformed = values.map(function (v) {
      return isNum(v) ? Math.pow(v, 1.0 / T_CHART_POWER) : NaN;
    });
    var meanT = nanMean(transformed);
    var mrs = movingRanges(transformed);
    var meanMr = mrs.length ? nanMean(mrs) : 0.0;
    if (!isNum(meanMr)) { meanMr = 0; }

    function back(x) {
      if (!isNum(x)) { return NaN; }
      return x > 0 ? Math.pow(x, T_CHART_POWER) : 0.0;
    }

    var n = values.length;
    return {
      values: values.slice(),
      mean: filled(n, back(meanT)),
      ucl: filled(n, back(meanT + SIGMA_MULTIPLIER * meanMr)),
      lcl: filled(n, back(meanT - SIGMA_MULTIPLIER * meanMr)),
      uwl: filled(n, back(meanT + WARN_MULTIPLIER * meanMr)),
      lwl: filled(n, back(meanT - WARN_MULTIPLIER * meanMr)),
      // The back-transform is not linear, so 1 sigma is taken on the transformed scale
      uzc: filled(n, back(meanT + SIGMA_MULTIPLIER / 3 * meanMr)),
      lzc: filled(n, back(meanT - SIGMA_MULTIPLIER / 3 * meanMr))
    };
  }

  function calcG(values) {
    if (values.some(function (v) { return isNum(v) && v < 0; })) {
      throw new Error(
        'g-chart values are non-negative counts of opportunities between rare events'
      );
    }
    var gBar = nanMean(values);
    var sigma = Math.sqrt(gBar * (gBar + 1.0));
    var n = values.length;
    return {
      values: values.slice(),
      mean: filled(n, gBar),
      ucl: filled(n, gBar + 3 * sigma),
      lcl: filled(n, Math.max(gBar - 3 * sigma, 0.0)),
      uwl: filled(n, gBar + 2 * sigma),
      lwl: filled(n, Math.max(gBar - 2 * sigma, 0.0))
    };
  }

  function calcRun(values) {
    return {
      values: values.slice(),
      mean: filled(values.length, nanMedian(values))
    };
  }

  /**
   * Calculate the centre line and 3-sigma / 2-sigma limits for a series.
   *
   * @param {number[]} values Measured values.
   * @param {string} chartType One of xmr|i|p|pprime|u|uprime|c|t|g|run.
   * @param {Object} [options] `subgroupSizes` (array, required for p/u and
   *   their Laney p'/u' variants).
   * @returns {Object} `{values, mean, ucl, lcl, uwl, lwl, uzc, lzc}` — limit
   *   arrays (3-sigma control limits, 2-sigma warning limits and the 1-sigma
   *   zone-C boundaries) are omitted for run charts. `values` may be rescaled
   *   (p/u charts).
   */
  function calculateControlLimits(values, chartType, options) {
    var opts = options || {};
    var key = normaliseChartType(chartType);

    if (!values || !values.length) {
      throw new Error('No values supplied for SPC calculation');
    }

    var subgroupSizes = opts.subgroupSizes;
    if (DENOMINATOR_CHART_TYPES.indexOf(key) !== -1) {
      if (!subgroupSizes || subgroupSizes.length !== values.length) {
        throw new Error(
          "Chart type '" + key + "' requires a denominator (subgroup size) " +
          'for every data point'
        );
      }
      for (var i = 0; i < subgroupSizes.length; i++) {
        if (!isNum(subgroupSizes[i]) || subgroupSizes[i] <= 0) {
          throw new Error('All denominator (subgroup size) values must be > 0');
        }
      }
    }

    var result;
    if (key === 'xmr') { result = calcXmr(values); }
    else if (key === 'p') { result = calcP(values, subgroupSizes); }
    else if (key === 'pprime') { result = calcPPrime(values, subgroupSizes); }
    else if (key === 'u') { result = calcU(values, subgroupSizes); }
    else if (key === 'uprime') { result = calcUPrime(values, subgroupSizes); }
    else if (key === 'c') { result = calcC(values); }
    else if (key === 't') { result = calcT(values); }
    else if (key === 'g') { result = calcG(values); }
    else { result = calcRun(values); }

    // Zone-C boundaries at 1 sigma, derived from the 3-sigma limits so every
    // chart type exposes them consistently (mirrors abspc/spc.py).
    if (result.ucl && result.lcl && !result.uzc) {
      result.uzc = result.mean.map(function (m, i) {
        return m + (result.ucl[i] - m) / 3.0;
      });
      result.lzc = result.mean.map(function (m, i) {
        return m - (m - result.lcl[i]) / 3.0;
      });
    }

    // Counts / proportions cannot go below zero
    if (['p', 'pprime', 'u', 'uprime', 'c', 't', 'g'].indexOf(key) !== -1) {
      result.lcl = clipLower(result.lcl, 0);
      result.lwl = clipLower(result.lwl, 0);
      result.lzc = clipLower(result.lzc, 0);
    }

    result.chartType = key;
    return result;
  }

  // -------------------------------------------------------------------------
  // Special-cause rules
  // -------------------------------------------------------------------------

  function rule1Astronomical(values, ucl, lcl) {
    return values.map(function (v, i) {
      return v > ucl[i] || v < lcl[i];
    });
  }

  // A run may not cross a rebase: each set of limits starts its counts afresh
  function samePhase(phase, a, b) {
    return !phase || phase[a] === phase[b];
  }

  function rule2Shift(values, centre, runLength, phase) {
    var n = values.length;
    var len = runLength || 8;
    var flags = filled(n, false);
    for (var start = 0; start <= n - len; start++) {
      var allAbove = true;
      var allBelow = true;
      for (var j = start; j < start + len; j++) {
        if (!samePhase(phase, start, j)) { allAbove = false; allBelow = false; break; }
        if (!(values[j] > centre[j])) { allAbove = false; }
        if (!(values[j] < centre[j])) { allBelow = false; }
      }
      if (allAbove || allBelow) {
        for (var k = start; k < start + len; k++) { flags[k] = true; }
      }
    }
    return flags;
  }

  /** Points in a run of `runLength` rising (`up`) or falling (`down`) values. */
  function trendRuns(values, runLength, phase) {
    var n = values.length;
    var len = runLength || 6;
    var up = filled(n, false);
    var down = filled(n, false);
    for (var start = 0; start <= n - len; start++) {
      var increasing = true;
      var decreasing = true;
      for (var j = start + 1; j < start + len; j++) {
        if (!samePhase(phase, start, j)) { increasing = false; decreasing = false; break; }
        if (!(values[j] > values[j - 1])) { increasing = false; }
        if (!(values[j] < values[j - 1])) { decreasing = false; }
      }
      if (increasing || decreasing) {
        for (var k = start; k < start + len; k++) {
          if (increasing) { up[k] = true; } else { down[k] = true; }
        }
      }
    }
    return { up: up, down: down };
  }

  function rule4TwoInThree(values, centre, uwl, lwl) {
    var n = values.length;
    var flags = filled(n, false);
    var beyond = new Array(n);
    var side = new Array(n);

    for (var i = 0; i < n; i++) {
      // As in the MDC tool: points beyond the limits count, and a point on the centre line counts as below it
      beyond[i] = values[i] > uwl[i] || values[i] < lwl[i];
      side[i] = values[i] > centre[i] ? 1 : -1;
    }

    for (var p = 0; p < n; p++) {
      if (!beyond[p]) { continue; }
      for (var ws = p - 2; ws <= p; ws++) {
        if (ws < 0 || ws + 3 > n) { continue; }
        var beyondCount = 0;
        var sideSum = 0;
        for (var j = ws; j < ws + 3; j++) {
          if (beyond[j]) { beyondCount++; }
          sideSum += side[j];
        }
        if (beyondCount >= 2 && Math.abs(sideSum) === 3) {
          flags[p] = true;
          break;
        }
      }
    }
    return flags;
  }

  /**
   * Apply NHS MDC rules 1-4 to a calculated series.
   * @param {Object} result Output of `calculateControlLimits` or
   *   `rebaseControlLimits`; shift and trend runs restart at each rebase.
   * @param {number} [shiftPoints] Run length for both the shift and the trend
   *   rule (default 8).
   * @returns {Object} `{rule1, rule2, rule3, rule4, trendUp, trendDown,
   *   specialCause}` boolean arrays.
   */
  function detectSpecialCauses(result, shiftPoints) {
    var runLength = coerceCount(shiftPoints, DEFAULT_SHIFT_POINTS, 2, 'shiftPoints');
    var values = result.values;
    var phase = result.rebasePhase;
    var rule1 = rule1Astronomical(values, result.ucl, result.lcl);
    var rule2 = rule2Shift(values, result.mean, runLength, phase);
    var trend = trendRuns(values, runLength, phase);
    var rule3 = trend.up.map(function (up, i) { return up || trend.down[i]; });
    var hasWarnings = !!(result.uwl && result.lwl);
    var rule4 = hasWarnings
      ? rule4TwoInThree(values, result.mean, result.uwl, result.lwl)
      : filled(values.length, false);

    return {
      rule1: rule1,
      rule2: rule2,
      rule3: rule3,
      rule4: rule4,
      trendUp: trend.up,
      trendDown: trend.down,
      specialCause: values.map(function (v, i) {
        return rule1[i] || rule2[i] || rule3[i] || rule4[i];
      })
    };
  }

  /**
   * Run-chart signals: shift (`shiftPoints`+ points one side of the median)
   * and trend (`shiftPoints`+ consecutive rises or falls), default 8.
   */
  function detectRunChartSignals(result, shiftPoints) {
    var runLength = coerceCount(shiftPoints, DEFAULT_SHIFT_POINTS, 2, 'shiftPoints');
    var values = result.values;
    var runShift = rule2Shift(values, result.mean, runLength);
    var trend = trendRuns(values, runLength);
    var runTrend = trend.up.map(function (up, i) { return up || trend.down[i]; });
    var signal = values.map(function (v, i) { return runShift[i] || runTrend[i]; });
    return {
      runShift: runShift,
      runTrend: runTrend,
      runSignal: signal,
      // Aliased so callers can colour run charts like SPC charts
      rule1: filled(values.length, false),
      rule2: runShift,
      rule3: runTrend,
      rule4: filled(values.length, false),
      trendUp: trend.up,
      trendDown: trend.down,
      specialCause: signal
    };
  }

  // -------------------------------------------------------------------------
  // Point colouring
  // -------------------------------------------------------------------------

  /**
   * Side of the centre line a special-cause point signals: 'high', 'low', or
   * 'both' for a point shared by a rising and a falling trend. As in the MDC
   * tool, a trend outranks a shift, 2-of-3 or a point outside the limits.
   */
  function signalSide(signals, values, mean, idx) {
    var up = !!(signals.trendUp && signals.trendUp[idx]);
    var down = !!(signals.trendDown && signals.trendDown[idx]);
    if (up && down) { return 'both'; }
    if (up || down) { return up ? 'high' : 'low'; }
    return values[idx] > mean[idx] ? 'high' : 'low';
  }

  function isImprovementSide(side, direction) {
    // The MDC tool draws improvement markers over concern markers
    return side === 'both' || side === (direction === 'high' ? 'high' : 'low');
  }

  /**
   * Determine the NHS MDC colour for every data point from the improvement
   * direction alone; a target never changes a point's colour.
   *
   * With no improvement direction the Making Data Count colour scheme does
   * not apply: special-cause points take the neutral `SPECIAL_CAUSE` colour.
   */
  function determinePointColours(result, signals, improvementDirection) {
    var direction = normaliseDirection(improvementDirection);
    var values = result.values;
    var colours = [];

    for (var i = 0; i < values.length; i++) {
      if (!signals.specialCause[i]) {
        colours.push(direction === null
          ? POINT_COLOURS.COMMON_CAUSE_PLAIN
          : POINT_COLOURS.COMMON_CAUSE);
      } else if (direction === null) {
        colours.push(POINT_COLOURS.SPECIAL_CAUSE);
      } else {
        colours.push(isImprovementSide(signalSide(signals, values, result.mean, i), direction)
          ? POINT_COLOURS.IMPROVEMENT
          : POINT_COLOURS.CONCERN);
      }
    }
    return colours;
  }

  // -------------------------------------------------------------------------
  // Auto-rebasing
  // -------------------------------------------------------------------------

  /**
   * Re-establish control limits with the Stable Shift Algorithm (Woodcock,
   * O'Connor & Bell, BMJ Qual Saf 2025; R package autospc).
   *
   * @param {number[]} values Measured values.
   * @param {string} chartType Any supported type except "run".
   * @param {Object} [options] `subgroupSizes`, `baselineLength` (points in the
   *   first set of limits, default periodMin), `periodMin` (points per later
   *   set of limits, default 21) and `shiftRuleThreshold` (default 8).
   * @returns {Object} Limits as `calculateControlLimits`, plus `rebasePhase`,
   *   `calcPeriod` (true where a point was used to calculate its limits) and
   *   `rebaseLog` (the algorithm's decisions).
   */
  function rebaseControlLimits(values, chartType, options) {
    var key = normaliseChartType(chartType);
    if (key === 'run') {
      throw new Error('Auto-rebasing is not supported for run charts');
    }
    return rebaseStableShift(values, key, options || {});
  }

  /** Whole number >= minimum, accepting Qlik's text values; `fallback` when unset. */
  function coerceCount(value, fallback, minimum, name) {
    var raw = typeof value === 'string' ? value.trim() : value;
    var num = typeof raw === 'string' && raw !== '' ? Number(raw) : raw;
    if (!isNum(num)) { return fallback; }
    if (num % 1 !== 0 || num < minimum) {
      throw new Error(name + ' must be a whole number of at least ' + minimum + ", got '" + value + "'");
    }
    return num;
  }

  function runSides(values, centre) {
    return values.map(function (v) {
      // A missing point or one on the centre line ends a run
      if (!isNum(v) || !isNum(centre) || v === centre) { return 0; }
      return v > centre ? 1 : -1;
    });
  }

  function forwardRunLengths(sides) {
    var out = filled(sides.length, 0);
    for (var i = sides.length - 1; i >= 0; i--) {
      if (sides[i] === 0) { continue; }
      out[i] = i + 1 < sides.length && sides[i + 1] === sides[i] ? out[i + 1] + 1 : 1;
    }
    return out;
  }

  /**
   * Stable Shift Algorithm (Woodcock, O'Connor & Bell, BMJ Qual Saf 2025;
   * R package autospc). Returns the calculation periods and a decision log.
   */
  function stableShiftPeriods(values, centreOf, periodMin, baselineLength, threshold) {
    var n = values.length;
    if (n < periodMin) {
      return {
        periods: [[0, n]],
        log: ['Fewer than ' + periodMin + ' points: one set of limits from all ' + n + ' points.']
      };
    }

    var base = Math.min(baselineLength, n);
    var periods = [[0, base]];
    var log = ['Limits established from points 1-' + base + '.'];
    var centre = centreOf(0, base);
    var counter = base;

    for (;;) {
      if (n - counter < periodMin) {
        log.push('Insufficient remaining data to re-establish limits.');
        break;
      }

      var sides = runSides(values, centre);
      var runs = forwardRunLengths(sides);
      var start = -1;
      for (var i = counter; i < n; i++) {
        if (runs[i] >= threshold) { start = i; break; }
      }
      if (start === -1) {
        log.push('No further shift rule breaks.');
        break;
      }
      if (n - start < periodMin) {
        log.push('Shift at point ' + (start + 1) + ', but fewer than ' + periodMin +
          ' points remain to form new limits.');
        break;
      }

      var direction = sides[start];
      var stop = start + periodMin;
      var candidateCentre = centreOf(start, stop);
      var candSides = runSides(values, candidateCentre);
      var candRuns = forwardRunLengths(candSides);

      // Runs are measured into later data, so overhanging reversions count
      var opposing = false;
      for (var j = start; j < stop; j++) {
        if (candSides[j] === -direction && candRuns[j] >= threshold) { opposing = true; break; }
      }
      if (opposing) {
        log.push('Shift at point ' + (start + 1) + ' rejected: it reverts within the candidate period.');
        counter = start + 1;
        continue;
      }

      var last = stop - 1;
      if (candSides[last] === -direction) {
        var runStart = last;
        while (runStart > start && candSides[runStart - 1] === candSides[last]) { runStart--; }
        if (runStart + candRuns[runStart] >= n) {
          log.push('Shift at point ' + (start + 1) + ' not yet confirmed: the final run of the ' +
            'candidate period could still become a reversion. Waiting for more data.');
          break;
        }
      }

      periods.push([start, stop]);
      log.push('Shift at point ' + (start + 1) + ' accepted: limits re-established from points ' +
        (start + 1) + '-' + stop + '.');
      centre = candidateCentre;
      counter = stop;
    }

    return { periods: periods, log: log };
  }

  /**
   * Centre line and per-point limit function for limits calculated from
   * `plotted[start, stop)`. `plotted` is already on the chart's scale.
   */
  function periodModel(key, plotted, sizes, start, stop) {
    if (DENOMINATOR_CHART_TYPES.indexOf(key) === -1) {
      var r = calculateControlLimits(plotted.slice(start, stop), key);
      return {
        centre: r.mean[0],
        at: function () {
          return {
            ucl: r.ucl[0], lcl: r.lcl[0], uwl: r.uwl[0], lwl: r.lwl[0],
            uzc: r.uzc[0], lzc: r.lzc[0]
          };
        }
      };
    }

    var isProportion = key === 'p' || key === 'pprime';
    var weighted = 0;
    for (var i = start; i < stop; i++) {
      if (isNum(plotted[i])) { weighted += plotted[i] * sizes[i]; }
    }
    var centre = weighted / nanSum(sizes.slice(start, stop));
    var unitSigma = function (size) {
      return Math.sqrt((isProportion ? centre * (1 - centre) : centre) / size);
    };
    var sigmaZ = key === 'pprime' || key === 'uprime'
      ? laneySigmaZ({
        series: plotted.slice(start, stop),
        centre: centre,
        sigma: sizes.slice(start, stop).map(unitSigma)
      })
      : 1;

    return {
      centre: centre,
      at: function (index) {
        var sigma = unitSigma(sizes[index]) * sigmaZ;
        return {
          ucl: centre + 3 * sigma,
          lcl: centre - 3 * sigma,
          uwl: centre + 2 * sigma,
          lwl: centre - 2 * sigma,
          uzc: centre + sigma,
          lzc: centre - sigma
        };
      }
    };
  }

  function rebaseStableShift(values, key, opts) {
    var periodMin = coerceCount(opts.periodMin, 21, 2, 'periodMin');
    var baselineLength = coerceCount(opts.baselineLength, periodMin, 2, 'baselineLength');
    var threshold = coerceCount(opts.shiftRuleThreshold, 8, 2, 'shiftRuleThreshold');

    // The full-series pass validates the inputs and converts counts to
    // proportions / rates once, so short slices are never re-detected.
    var full = calculateControlLimits(values, key, { subgroupSizes: opts.subgroupSizes });
    var plotted = full.values;
    var sizes = opts.subgroupSizes;
    var n = plotted.length;

    var models = {};
    function modelFor(start, stop) {
      var id = start + ':' + stop;
      if (!models[id]) { models[id] = periodModel(key, plotted, sizes, start, stop); }
      return models[id];
    }

    var found = stableShiftPeriods(
      plotted,
      function (start, stop) { return modelFor(start, stop).centre; },
      periodMin, baselineLength, threshold
    );

    var result = {
      values: plotted,
      mean: new Array(n), ucl: new Array(n), lcl: new Array(n),
      uwl: new Array(n), lwl: new Array(n), uzc: new Array(n), lzc: new Array(n),
      rebasePhase: filled(n, 0),
      calcPeriod: filled(n, false),
      rebaseLog: found.log,
      chartType: key
    };

    var periods = found.periods;
    periods.forEach(function (period, phase) {
      var model = modelFor(period[0], period[1]);
      var displayEnd = phase + 1 < periods.length ? periods[phase + 1][0] : n;
      for (var i = period[0]; i < displayEnd; i++) {
        var limits = model.at(i);
        result.mean[i] = model.centre;
        result.ucl[i] = limits.ucl;
        result.lcl[i] = limits.lcl;
        result.uwl[i] = limits.uwl;
        result.lwl[i] = limits.lwl;
        result.uzc[i] = limits.uzc;
        result.lzc[i] = limits.lzc;
        result.rebasePhase[i] = phase;
        result.calcPeriod[i] = i < period[1];
      }
    });

    if (key !== 'xmr') {
      result.lcl = clipLower(result.lcl, 0);
      result.lwl = clipLower(result.lwl, 0);
      result.lzc = clipLower(result.lzc, 0);
    }
    return result;
  }

  // -------------------------------------------------------------------------
  // Variation & assurance
  // -------------------------------------------------------------------------

  var VARIATION_LABELS = {
    common_cause: 'Common-cause variation',
    improvement_high: 'Special-cause variation \u2014 Improvement (high)',
    improvement_low: 'Special-cause variation \u2014 Improvement (low)',
    concern_high: 'Special-cause variation \u2014 Concern (high)',
    concern_low: 'Special-cause variation \u2014 Concern (low)',
    neither_high: 'Special-cause variation \u2014 High (no improvement direction)',
    neither_low: 'Special-cause variation \u2014 Low (no improvement direction)'
  };

  var ASSURANCE_LABELS = {
    pass: 'Consistently passing the target',
    hit_or_miss: 'Hit or miss \u2014 may or may not meet the target',
    fail: 'Consistently failing the target',
    no_target: 'No target set'
  };

  /**
   * Classify the variation icon from the latest point, as the MDC tool does:
   * common cause unless the latest point itself is special cause. Without an
   * improvement direction the special cause is `neither_high` / `neither_low`.
   */
  function determineVariationType(result, signals, improvementDirection) {
    var direction = normaliseDirection(improvementDirection);
    var last = signals && signals.specialCause ? signals.specialCause.length - 1 : -1;
    if (last < 0 || !signals.specialCause[last]) { return 'common_cause'; }

    // Classified exactly as the latest point is coloured, so icon and chart agree
    var side = signalSide(signals, result.values, result.mean, last);
    if (direction === null) { return side === 'low' ? 'neither_low' : 'neither_high'; }
    if (isImprovementSide(side, direction)) {
      return direction === 'high' ? 'improvement_high' : 'improvement_low';
    }
    return direction === 'high' ? 'concern_low' : 'concern_high';
  }

  /**
   * Classify assurance against a target using the most recent phase limits.
   * Assurance needs an improvement direction, so `no_target` is returned when
   * none has been declared.
   */
  function determineAssuranceType(result, target, improvementDirection) {
    // Handle dynamic target array by using the last value
    var targetValue = Array.isArray(target) && target.length > 0
      ? target[target.length - 1]
      : target;

    var direction = normaliseDirection(improvementDirection);
    if (direction === null) { return 'no_target'; }
    if (!isNum(targetValue)) { return 'no_target'; }
    if (!result.ucl || !result.lcl) { return 'no_target'; }
    var ucl = result.ucl[result.ucl.length - 1];
    var lcl = result.lcl[result.lcl.length - 1];

    if (direction === 'high') {
      if (targetValue <= lcl) { return 'pass'; }
      if (targetValue >= ucl) { return 'fail'; }
      return 'hit_or_miss';
    }
    if (targetValue >= ucl) { return 'pass'; }
    if (targetValue <= lcl) { return 'fail'; }
    return 'hit_or_miss';
  }

  /**
   * Assess whether a chart follows the NHS Making Data Count methodology.
   *
   * A chart is MDC compliant when an improvement direction has been declared
   * (without one the variation and assurance icons cannot be assigned),
   * process control limits are present (a run chart alone is not an MDC SPC
   * chart) and at least `minPoints` points are plotted.
   *
   * @param {Object} result Output of `calculateControlLimits` / `analyse`.
   * @param {string|null} improvementDirection 'high', 'low' or null.
   * @param {number} [minPoints] Defaults to `SPC_MIN_DATA_POINTS`.
   * @returns {Object} `{compliant: boolean, reasons: string[]}`
   */
  function determineMdcCompliance(result, improvementDirection, minPoints) {
    var required = isNum(minPoints) ? minPoints : SPC_MIN_DATA_POINTS;
    var pointCount = (result && result.values ? result.values : []).length;
    var reasons = [];

    if (normaliseDirection(improvementDirection) === null) {
      reasons.push('No improvement direction set');
    }
    if (!result || !result.ucl || !result.lcl) {
      reasons.push('No process control limits');
    }
    if (pointCount < required) {
      reasons.push('Fewer than ' + required + ' data points (' + pointCount + ' provided)');
    }

    return { compliant: reasons.length === 0, reasons: reasons };
  }

  // -------------------------------------------------------------------------
  // Chart-type auto detection
  // -------------------------------------------------------------------------

  /**
   * Recommend a chart type from the shape of the data.
   * @returns {Object} `{chartType, reasoning}`
   */
  function detectChartType(values, hasDenominator) {
    var valid = validValues(values);
    if (!valid.length) {
      throw new Error('No valid numeric values found in data');
    }

    var maxValue = Math.max.apply(null, valid);
    var meanValue = nanMean(valid);
    var hasDecimals = valid.some(function (v) { return v % 1 !== 0; });
    var allIntegers = valid.every(function (v) { return v % 1 === 0; });
    var allPositive = valid.every(function (v) { return v >= 0; });
    var range01 = valid.every(function (v) { return v >= 0 && v <= 1; });
    var smallIntegers = valid.every(function (v) { return v >= 0 && v <= 50 && v % 1 === 0; });

    if (hasDenominator && range01 && hasDecimals) {
      return { chartType: 'p', reasoning: 'Proportions (0-1) with a denominator supplied' };
    }
    if (hasDenominator && allIntegers && allPositive) {
      return { chartType: 'u', reasoning: 'Integer counts with a denominator supplied' };
    }
    if (range01 && hasDecimals) {
      return {
        chartType: 'p',
        reasoning: 'Values appear to be proportions (0-1 range with decimals)'
      };
    }
    if (allIntegers && allPositive && smallIntegers && maxValue <= 10 && meanValue < 5) {
      return {
        chartType: 'c',
        reasoning: 'Small integer counts suggest a c chart (fixed population)'
      };
    }
    if (allIntegers && allPositive) {
      return { chartType: 'c', reasoning: 'Positive integer values suggest count data (c chart)' };
    }
    return {
      chartType: 'xmr',
      reasoning: 'Continuous or negative values suggest individual measurements (I chart)'
    };
  }

  // -------------------------------------------------------------------------
  // High-level analysis used by the Qlik visualisations
  // -------------------------------------------------------------------------

  function parseTarget(target) {
    if (target === null || target === undefined || target === '') { return null; }
    
    // Handle array of targets (dynamic targets)
    if (Array.isArray(target)) {
      var parsed = target.map(function(t) {
        var num = Number(t);
        return isNum(num) ? num : NaN;
      });
      // Return null if all values are NaN, otherwise return the array
      var hasValidTarget = parsed.some(function(t) { return isNum(t); });
      return hasValidTarget ? parsed : null;
    }
    
    // Handle single numeric target
    var num = Number(target);
    return isNum(num) ? num : null;
  }

  /**
   * Run the full NHS MDC analysis for a series.
   *
   * @param {number[]} rawValues Measured values in time order.
   * @param {Object} [options]
   *   - chartType: 'auto' (default) or any supported type
   *   - subgroupSizes: denominators for p/u charts
   *   - improvementDirection: 'high' (default), 'low' or null / 'none' for a
   *     plain SPC chart with no Making Data Count colours or icons
   *   - target: number or null
   *   - autoRebase: boolean (default false); limits are re-established with
   *     the Stable Shift Algorithm
   *   - baseline: points in the first set of limits (default periodMin)
   *   - periodMin: points per later set of limits (default 21)
   *   - shiftPoints: run length for the shift rule, the trend rule and
   *     rebasing (default 8). `minPhaseLength` is accepted as an older name.
   * @returns {Object} Analysis containing values, limits, signals, colours,
   *   variation and assurance classifications and summary statistics.
   */
  function analyse(rawValues, options) {
    var opts = options || {};
    var values = (rawValues || []).map(function (v) {
      var num = Number(v);
      return isNum(num) ? num : NaN;
    });

    if (!values.length) {
      throw new Error('No data available');
    }

    var subgroupSizes = opts.subgroupSizes && opts.subgroupSizes.length === values.length
      ? opts.subgroupSizes.map(Number)
      : null;
    var hasDenominator = !!subgroupSizes;
    var requested = (opts.chartType || 'auto').toString().toLowerCase();
    var detection = null;
    var chartType = requested;

    if (requested === 'auto') {
      detection = detectChartType(values, hasDenominator);
      chartType = detection.chartType;
    }
    chartType = normaliseChartType(chartType);

    var assumedDenominator = null;
    if (DENOMINATOR_CHART_TYPES.indexOf(chartType) !== -1 && !hasDenominator) {
      // Mirror the Python / Looker default assumptions rather than failing
      var isProportion = chartType === 'p' || chartType === 'pprime';
      assumedDenominator = isProportion ? 100 : 1;
      subgroupSizes = filled(values.length, assumedDenominator);
      hasDenominator = true;
    }

    var direction = normaliseDirection(
      opts.improvementDirection === undefined ? 'high' : opts.improvementDirection
    );
    var isMdc = direction !== null;
    var target = parseTarget(opts.target);
    var shiftPoints = coerceCount(
      opts.shiftPoints,
      coerceCount(opts.minPhaseLength, DEFAULT_SHIFT_POINTS, 2, 'minPhaseLength'),
      2, 'shiftPoints'
    );

    var result;
    if (opts.autoRebase && chartType !== 'run') {
      result = rebaseControlLimits(values, chartType, {
        periodMin: opts.periodMin,
        baselineLength: opts.baseline,
        shiftRuleThreshold: shiftPoints,
        subgroupSizes: subgroupSizes
      });
    } else {
      result = calculateControlLimits(values, chartType, { subgroupSizes: subgroupSizes });
      result.rebasePhase = filled(values.length, 0);
      result.calcPeriod = filled(values.length, true);
      result.rebaseLog = [];
    }

    var signals = chartType === 'run'
      ? detectRunChartSignals(result, shiftPoints)
      : detectSpecialCauses(result, shiftPoints);

    var variationType = determineVariationType(result, signals, direction);
    var assuranceType = chartType === 'run'
      ? 'no_target'
      : determineAssuranceType(result, target, direction);
    var compliance = determineMdcCompliance(result, direction);

    return {
      chartType: chartType,
      requestedChartType: requested,
      detection: detection,
      assumedDenominator: assumedDenominator,
      values: result.values,
      mean: result.mean,
      ucl: result.ucl || null,
      lcl: result.lcl || null,
      uwl: result.uwl || null,
      lwl: result.lwl || null,
      uzc: result.uzc || null,
      lzc: result.lzc || null,
      rebasePhase: result.rebasePhase,
      calcPeriod: result.calcPeriod,
      rebaseLog: result.rebaseLog,
      signals: signals,
      colours: determinePointColours(result, signals, direction),
      variation: variationType,
      variationLabel: VARIATION_LABELS[variationType],
      assurance: assuranceType,
      assuranceLabel: ASSURANCE_LABELS[assuranceType],
      improvementDirection: direction,
      isMdc: isMdc,
      mdcCompliance: compliance,
      target: target,
      shiftPoints: shiftPoints,
      rulesTriggered: {
        R1: signals.rule1.filter(Boolean).length,
        R2: signals.rule2.filter(Boolean).length,
        R3: signals.rule3.filter(Boolean).length,
        R4: signals.rule4.filter(Boolean).length
      },
      pointCount: values.length,
      hasEnoughData: values.length >= SPC_MIN_DATA_POINTS,
      latestValue: result.values[result.values.length - 1]
    };
  }

  return {
    NHS_COLOURS: NHS_COLOURS,
    POINT_COLOURS: POINT_COLOURS,
    SPC_MIN_DATA_POINTS: SPC_MIN_DATA_POINTS,
    DEFAULT_SHIFT_POINTS: DEFAULT_SHIFT_POINTS,
    SUPPORTED_CHART_TYPES: SUPPORTED_CHART_TYPES,
    VARIATION_LABELS: VARIATION_LABELS,
    ASSURANCE_LABELS: ASSURANCE_LABELS,
    calculateControlLimits: calculateControlLimits,
    detectSpecialCauses: detectSpecialCauses,
    detectRunChartSignals: detectRunChartSignals,
    determinePointColours: determinePointColours,
    rebaseControlLimits: rebaseControlLimits,
    determineVariationType: determineVariationType,
    determineAssuranceType: determineAssuranceType,
    determineMdcCompliance: determineMdcCompliance,
    normaliseDirection: normaliseDirection,
    detectChartType: detectChartType,
    analyse: analyse
  };
}));
