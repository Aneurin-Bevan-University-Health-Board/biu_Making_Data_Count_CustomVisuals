/**
 * spc-render.js
 * =============
 * Dependency-free SVG rendering helpers shared by the NHS Making Data Count
 * Qlik Sense extensions.
 *
 * Everything is drawn with plain DOM/SVG APIs so the extensions work on
 * Qlik Sense Enterprise on Windows (client-managed) without needing any
 * third-party charting library to be whitelisted on the server.
 */
(function (root, factory) {
  'use strict';
  if (typeof define === 'function' && define.amd) {
    define(['./spc-engine', './build-info'], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./spc-engine'), require('./build-info'));
  } else {
    root.NhsMdcSpcRender = factory(root.NhsMdcSpcEngine, root.NhsMdcBuildInfo);
  }
}(typeof self !== 'undefined' ? self : this, function (engine, buildInfo) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var COLOURS = engine.NHS_COLOURS;
  var BUILD_LABEL = (buildInfo && buildInfo.label) || '';

  var CHART_TYPE_LABELS = {
    xmr: 'I chart',
    p: 'p chart',
    pprime: "p' chart",
    u: 'u chart',
    uprime: "u' chart",
    c: 'c chart',
    t: 't chart',
    g: 'g chart',
    run: 'Run chart'
  };

  // -------------------------------------------------------------------------
  // Generic helpers
  // -------------------------------------------------------------------------

  function svgEl(name, attributes) {
    var el = document.createElementNS(SVG_NS, name);
    if (attributes) {
      Object.keys(attributes).forEach(function (key) {
        el.setAttribute(key, attributes[key]);
      });
    }
    return el;
  }

  function text(parent, content, attributes) {
    var el = svgEl('text', attributes);
    el.textContent = content;
    parent.appendChild(el);
    return el;
  }

  // Shows when the visual was generated, by whom and in which app. Falls back
  // to the build label so a visual still identifies itself if the Qlik context
  // cannot be resolved.
  function stampFor(opts) {
    var stamp = (opts && opts.stampText) || BUILD_LABEL;
    if (!stamp || (opts && opts.showBuildStamp === false)) { return ''; }
    return stamp;
  }

  function buildStampElement(opts) {
    var label = stampFor(opts);
    if (!label) { return null; }
    var el = document.createElement('div');
    el.className = 'nhs-mdc-build-stamp';
    el.textContent = label;
    tooltip(el, (opts && opts.stampTooltip) || BUILD_LABEL);
    el.style.fontFamily = 'Arial, Helvetica, sans-serif';
    el.style.fontSize = '9px';
    el.style.color = '#768692';
    el.style.textAlign = 'right';
    el.style.padding = '2px 4px';
    return el;
  }

  // Native title / <title> tooltips are slow and unreliable inside the Qlik
  // client, so one shared HTML tooltip follows the pointer instead.
  var TIP_ID = 'nhs-mdc-tooltip';

  function tipNode() {
    var tip = document.getElementById(TIP_ID);
    if (tip) { return tip; }
    tip = document.createElement('div');
    tip.id = TIP_ID;
    tip.setAttribute('role', 'tooltip');
    var style = tip.style;
    style.position = 'fixed';
    style.zIndex = '100000';
    style.pointerEvents = 'none';
    style.display = 'none';
    style.maxWidth = '320px';
    style.padding = '6px 8px';
    style.borderRadius = '3px';
    style.background = 'rgba(35,31,32,0.92)';
    style.color = '#FFFFFF';
    style.fontFamily = 'Arial, Helvetica, sans-serif';
    style.fontSize = '12px';
    style.lineHeight = '1.4';
    style.whiteSpace = 'pre-line';
    style.boxShadow = '0 2px 6px rgba(0,0,0,0.25)';
    document.body.appendChild(tip);
    return tip;
  }

  function placeTip(tip, clientX, clientY) {
    var gap = 14;
    var x = clientX + gap;
    var y = clientY + gap;
    var w = tip.offsetWidth;
    var h = tip.offsetHeight;
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    if (x + w > vw - 4) { x = Math.max(clientX - gap - w, 4); }
    if (y + h > vh - 4) { y = Math.max(clientY - gap - h, 4); }
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function hideTip() {
    if (typeof document === 'undefined') { return; }
    var tip = document.getElementById(TIP_ID);
    if (tip) { tip.style.display = 'none'; }
  }

  function tooltip(el, content) {
    if (!content) { return el; }
    if (!el.getAttribute('aria-label')) { el.setAttribute('aria-label', content); }
    el.addEventListener('mouseenter', function (event) {
      var tip = tipNode();
      tip.textContent = content;
      tip.style.display = 'block';
      placeTip(tip, event.clientX, event.clientY);
    });
    el.addEventListener('mousemove', function (event) {
      var tip = document.getElementById(TIP_ID);
      if (tip && tip.style.display !== 'none') { placeTip(tip, event.clientX, event.clientY); }
    });
    el.addEventListener('mouseleave', hideTip);
    return el;
  }

  function formatNumber(value, decimals) {
    if (value === null || value === undefined || isNaN(value) || !isFinite(value)) {
      return 'n/a';
    }
    var dp = (decimals === null || decimals === undefined) ? 2 : decimals;
    return Number(value).toFixed(dp);
  }

  /**
   * Resolve the value formatter for a render call: `opts.formatValue` when the
   * caller has one (built from the measure's own number format), otherwise a
   * plain fixed-decimal formatter.
   */
  function formatterFor(opts) {
    if (opts && typeof opts.formatValue === 'function') {
      return function (value) {
        if (value === null || value === undefined || isNaN(value) || !isFinite(value)) {
          return 'n/a';
        }
        return opts.formatValue(value);
      };
    }
    var decimals = opts ? opts.decimals : undefined;
    return function (value) { return formatNumber(value, decimals); };
  }

  function niceTicks(min, max, count) {
    if (!isFinite(min) || !isFinite(max)) { return [0, 1]; }
    if (min === max) { return [min]; }
    var span = max - min;
    var step = Math.pow(10, Math.floor(Math.log(span / count) / Math.LN10));
    var error = span / count / step;
    if (error >= 7.5) { step *= 10; }
    else if (error >= 3) { step *= 5; }
    else if (error >= 1.5) { step *= 2; }

    var ticks = [];
    var start = Math.ceil(min / step) * step;
    for (var v = start; v <= max + step / 1000; v += step) {
      ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
    }
    return ticks;
  }

  function linearScale(domain, range) {
    var d0 = domain[0];
    var d1 = domain[1];
    var r0 = range[0];
    var r1 = range[1];
    var span = (d1 - d0) || 1;
    return function (value) {
      return r0 + ((value - d0) / span) * (r1 - r0);
    };
  }

  function clearElement(element) {
    hideTip();
    while (element.firstChild) {
      element.removeChild(element.firstChild);
    }
  }

  /**
   * Render a plain (escaped) message inside a container element.
   */
  function renderMessage(element, message, isError) {
    clearElement(element);
    var div = document.createElement('div');
    div.className = 'nhs-mdc-message' + (isError ? ' nhs-mdc-message--error' : '');
    div.style.padding = '16px';
    div.style.fontFamily = 'Arial, Helvetica, sans-serif';
    div.style.fontSize = '13px';
    div.style.color = isError ? '#8A1538' : '#425563';
    div.textContent = message;
    element.appendChild(div);
  }

  // -------------------------------------------------------------------------
  // NHS MDC variation / assurance icons (drawn as SVG, no binary assets)
  // -------------------------------------------------------------------------

  var VARIATION_ICON_COLOURS = {
    common_cause: COLOURS.GREY,
    improvement_high: COLOURS.BLUE,
    improvement_low: COLOURS.BLUE,
    concern_high: COLOURS.ORANGE,
    concern_low: COLOURS.ORANGE,
    neither_high: COLOURS.PURPLE,
    neither_low: COLOURS.PURPLE
  };

  var ASSURANCE_ICON_COLOURS = {
    pass: COLOURS.BLUE,
    hit_or_miss: COLOURS.WARM_YELLOW,
    fail: COLOURS.ORANGE,
    no_target: COLOURS.GREY
  };

  /**
   * Build a variation icon group: a circle with an up arrow, down arrow or
   * "common cause" tilde, coloured blue (improvement), orange (concern) or
   * grey (common cause).
   */
  function variationIcon(type, size) {
    var s = size || 34;
    var g = svgEl('g', { class: 'nhs-mdc-icon nhs-mdc-icon--variation' });
    var colour = VARIATION_ICON_COLOURS[type] || COLOURS.GREY;
    var r = s / 2;

    g.appendChild(svgEl('circle', {
      cx: r, cy: r, r: r - 1, fill: '#FFFFFF', stroke: colour, 'stroke-width': 2
    }));

    if (type === 'common_cause') {
      g.appendChild(svgEl('path', {
        d: 'M ' + (r - s * 0.26) + ' ' + r +
           ' q ' + (s * 0.13) + ' ' + (-s * 0.20) + ' ' + (s * 0.26) + ' 0' +
           ' q ' + (s * 0.13) + ' ' + (s * 0.20) + ' ' + (s * 0.26) + ' 0',
        fill: 'none', stroke: colour, 'stroke-width': 2.4, 'stroke-linecap': 'round'
      }));
    } else {
      var up = type === 'improvement_high' || type === 'concern_high' || type === 'neither_high';
      var tipY = up ? s * 0.26 : s * 0.74;
      var tailY = up ? s * 0.74 : s * 0.26;
      var headOffset = up ? s * 0.18 : -s * 0.18;
      g.appendChild(svgEl('path', {
        d: 'M ' + r + ' ' + tailY + ' L ' + r + ' ' + tipY,
        stroke: colour, 'stroke-width': 2.6, 'stroke-linecap': 'round'
      }));
      g.appendChild(svgEl('path', {
        d: 'M ' + (r - s * 0.16) + ' ' + (tipY + headOffset) +
           ' L ' + r + ' ' + tipY +
           ' L ' + (r + s * 0.16) + ' ' + (tipY + headOffset),
        fill: 'none', stroke: colour, 'stroke-width': 2.6,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round'
      }));
    }

    return g;
  }

  /**
   * Build an assurance icon group: a target-style circle containing a tick
   * (pass), a cross (fail), a question mark (hit or miss) or a dash.
   */
  function assuranceIcon(type, size) {
    var s = size || 34;
    var g = svgEl('g', { class: 'nhs-mdc-icon nhs-mdc-icon--assurance' });
    var colour = ASSURANCE_ICON_COLOURS[type] || COLOURS.GREY;
    var r = s / 2;

    g.appendChild(svgEl('polygon', {
      points: [
        r + ',' + (s * 0.04),
        (s * 0.96) + ',' + r,
        r + ',' + (s * 0.96),
        (s * 0.04) + ',' + r
      ].join(' '),
      fill: '#FFFFFF', stroke: colour, 'stroke-width': 2
    }));

    if (type === 'pass') {
      g.appendChild(svgEl('path', {
        d: 'M ' + (s * 0.30) + ' ' + (s * 0.52) +
           ' L ' + (s * 0.45) + ' ' + (s * 0.67) +
           ' L ' + (s * 0.72) + ' ' + (s * 0.36),
        fill: 'none', stroke: colour, 'stroke-width': 2.6,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round'
      }));
    } else if (type === 'fail') {
      g.appendChild(svgEl('path', {
        d: 'M ' + (s * 0.34) + ' ' + (s * 0.34) + ' L ' + (s * 0.66) + ' ' + (s * 0.66) +
           ' M ' + (s * 0.66) + ' ' + (s * 0.34) + ' L ' + (s * 0.34) + ' ' + (s * 0.66),
        fill: 'none', stroke: colour, 'stroke-width': 2.6, 'stroke-linecap': 'round'
      }));
    } else if (type === 'hit_or_miss') {
      text(g, '?', {
        x: r, y: r + s * 0.16, 'text-anchor': 'middle',
        'font-family': 'Arial, Helvetica, sans-serif',
        'font-size': s * 0.48, 'font-weight': 'bold', fill: colour
      });
    } else {
      g.appendChild(svgEl('path', {
        d: 'M ' + (s * 0.32) + ' ' + r + ' L ' + (s * 0.68) + ' ' + r,
        stroke: colour, 'stroke-width': 2.6, 'stroke-linecap': 'round'
      }));
    }

    return g;
  }

  /**
   * Build an improvement-direction icon: a circle containing a plain up or
   * down arrow, mirroring improvement_direction_high/low.png in abspc.
   */
  function improvementDirectionIcon(direction, size) {
    var s = size || 34;
    var g = svgEl('g', { class: 'nhs-mdc-icon nhs-mdc-icon--direction' });
    var colour = COLOURS.BLUE;
    var r = s / 2;
    var up = direction !== 'low';
    var tipY = up ? s * 0.22 : s * 0.78;
    var tailY = up ? s * 0.78 : s * 0.22;
    var headOffset = up ? s * 0.14 : -s * 0.14;

    g.appendChild(svgEl('circle', {
      cx: r, cy: r, r: r - 1, fill: COLOURS.PALE_GREY, stroke: colour, 'stroke-width': 2
    }));
    g.appendChild(svgEl('path', {
      d: 'M ' + r + ' ' + tailY + ' L ' + r + ' ' + tipY,
      stroke: colour, 'stroke-width': 2.2, 'stroke-linecap': 'round'
    }));
    g.appendChild(svgEl('path', {
      d: 'M ' + (r - s * 0.13) + ' ' + (tipY + headOffset) +
         ' L ' + r + ' ' + tipY +
         ' L ' + (r + s * 0.13) + ' ' + (tipY + headOffset),
      fill: 'none', stroke: colour, 'stroke-width': 2.2,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    }));

    return g;
  }

  /**
   * Build the Making Data Count compliance badge: a tick in a circle, NHS
   * Green when the chart follows the MDC methodology and grey when it does
   * not.
   */
  function complianceIcon(compliant, size) {
    var s = size || 34;
    var g = svgEl('g', { class: 'nhs-mdc-icon nhs-mdc-icon--compliance' });
    var colour = compliant ? COLOURS.GREEN : COLOURS.GREY;
    var r = s / 2;

    g.appendChild(svgEl('circle', {
      cx: r, cy: r, r: r - 1, fill: '#FFFFFF', stroke: colour, 'stroke-width': 2
    }));
    g.appendChild(svgEl('path', {
      d: 'M ' + (s * 0.28) + ' ' + (s * 0.52) +
         ' L ' + (s * 0.44) + ' ' + (s * 0.68) +
         ' L ' + (s * 0.74) + ' ' + (s * 0.33),
      fill: 'none', stroke: colour, 'stroke-width': 2.6,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    }));

    return g;
  }

  function complianceLabel(compliance) {
    if (!compliance) { return 'Making Data Count compliance unknown'; }
    if (compliance.compliant) { return 'Making Data Count compliant'; }
    return 'Not Making Data Count compliant: ' + (compliance.reasons || []).join('; ');
  }

  function directionLabel(direction) {
    return direction === 'low' ? 'Lower is better' : 'Higher is better';
  }

  // -------------------------------------------------------------------------
  // SPC chart
  // -------------------------------------------------------------------------

  // Layout constants for the rotated period labels and the footer beneath them
  var LABEL_OFFSET = 16;                          // first baseline below the axis
  var LABEL_CHAR_WIDTH = 5.4;                     // approx width of a 10px character
  var LABEL_SIN = Math.sin(40 * Math.PI / 180);   // labels are rotated by -40 degrees
  var LABEL_BAND_MIN = 30;
  var LABEL_BAND_MAX = 90;
  var LEGEND_HEIGHT = 20;
  var ICON_ROW_HEIGHT = 38;
  var ICON_SIZE = 30;
  var ICON_GAP = 6;

  function stepPath(xScale, yScale, series, include) {
    var d = '';
    var drawing = false;
    for (var i = 0; i < series.length; i++) {
      var y = yScale(series[i]);
      if ((include && !include(i)) || !isFinite(y)) {
        drawing = false;
        continue;
      }
      var x0 = i === 0 ? xScale(0) : (xScale(i - 1) + xScale(i)) / 2;
      var x1 = i === series.length - 1
        ? xScale(series.length - 1)
        : (xScale(i) + xScale(i + 1)) / 2;
      d += (drawing ? ' L ' : ' M ') + x0 + ' ' + y + ' L ' + x1 + ' ' + y;
      drawing = true;
    }
    return d;
  }

  function drawLimitSeries(group, xScale, yScale, series, colour, dash, width) {
    if (!series) { return; }
    var d = stepPath(xScale, yScale, series, null);
    if (!d) { return; }
    var path = svgEl('path', {
      d: d,
      fill: 'none',
      stroke: colour,
      'stroke-width': width || 1
    });
    if (dash) { path.setAttribute('stroke-dasharray', dash); }
    group.appendChild(path);
  }

  // -------------------------------------------------------------------------
  // Zoom / pan / lasso
  // -------------------------------------------------------------------------

  var MIN_VIEW_SPAN = 4;
  var ZOOM_RATE = 1.0015;   // per wheel pixel; one mouse notch (~100px) is ~16%
  var clipCounter = 0;

  /** Keep a zoom window (in point-index units) inside the data. */
  function clampView(view, n) {
    var full = Math.max(n - 1, 1);
    if (!view || n < 3) { return { start: 0, end: full }; }
    var span = Math.min(Math.max(view.end - view.start, Math.min(MIN_VIEW_SPAN, full)), full);
    var start = Math.min(Math.max(view.start, 0), full - span);
    return { start: start, end: start + span };
  }

  function pointInPolygon(x, y, polygon) {
    var inside = false;
    for (var i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      var xi = polygon[i][0], yi = polygon[i][1];
      var xj = polygon[j][0], yj = polygon[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  /**
   * Mouse-wheel zoom, Shift+wheel / horizontal-wheel pan, double-click or
   * "Reset zoom" to zoom out, and drag to lasso-select points.
   */
  function attachInteractions(svg, element, analysis, opts, frame) {
    var n = frame.n;
    var plotWidth = frame.plotWidth;
    var plotHeight = frame.plotHeight;
    var fullView = { start: 0, end: Math.max(n - 1, 1) };

    svg.style.userSelect = 'none';

    function plotPoint(event, matrix) {
      var pt = svg.createSVGPoint();
      pt.x = event.clientX;
      pt.y = event.clientY;
      var inverse = matrix || screenToSvg();
      var local = inverse ? pt.matrixTransform(inverse) : pt;
      var x = local.x - frame.margin.left;
      var y = local.y - frame.margin.top;
      return { x: x, y: y, inside: x >= 0 && x <= plotWidth && y >= 0 && y <= plotHeight };
    }

    function screenToSvg() {
      var ctm = svg.getScreenCTM();
      return ctm ? ctm.inverse() : null;
    }

    // Wheel events arrive faster than a redraw, so they accumulate on the
    // pending view and are drawn once per animation frame.
    function redraw(next) {
      element.__nhsMdcPendingView = next;
      if (element.__nhsMdcFrame) { return; }
      element.__nhsMdcFrame = true;
      var schedule = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
      schedule(function () {
        var pending = element.__nhsMdcPendingView;
        element.__nhsMdcFrame = null;
        element.__nhsMdcPendingView = null;
        if (typeof opts.onViewChange === 'function') { opts.onViewChange(pending); }
        var nextOpts = {};
        Object.keys(opts).forEach(function (key) { nextOpts[key] = opts[key]; });
        nextOpts.view = pending;
        renderChart(element, analysis, nextOpts);
      });
    }

    if (n >= 3) {
      svg.addEventListener('wheel', function (event) {
        var p = plotPoint(event);
        if (!p.inside) { return; }
        event.preventDefault();
        hideTip();

        var base = element.__nhsMdcPendingView || frame.view;
        var span = base.end - base.start;
        var unit = event.deltaMode === 1 ? 33 : (event.deltaMode === 2 ? plotWidth : 1);
        var dx = event.deltaX * unit;
        var dy = event.deltaY * unit;
        var next;

        if (event.shiftKey || Math.abs(dx) > Math.abs(dy)) {
          var shift = (dx || dy) / plotWidth * span;
          next = { start: base.start + shift, end: base.end + shift };
        } else {
          var ratio = p.x / plotWidth;
          var anchor = base.start + ratio * span;
          var newSpan = span * Math.pow(ZOOM_RATE, dy);
          next = { start: anchor - ratio * newSpan, end: anchor + (1 - ratio) * newSpan };
        }

        next = clampView(next, n);
        if (next.start !== base.start || next.end !== base.end) { redraw(next); }
      }, { passive: false });

      svg.addEventListener('dblclick', function (event) {
        if (frame.zoomed && plotPoint(event).inside) { redraw(fullView); }
      });

      if (frame.zoomed) {
        var button = svgEl('g', {
          transform: 'translate(' + (plotWidth - 78) + ',4)',
          class: 'nhs-mdc-reset-zoom'
        });
        button.style.cursor = 'pointer';
        button.appendChild(svgEl('rect', {
          width: 74, height: 20, rx: 3, fill: '#FFFFFF', stroke: COLOURS.GREY, 'stroke-width': 1
        }));
        text(button, 'Reset zoom', {
          x: 37, y: 14, 'text-anchor': 'middle',
          'font-family': 'Arial, Helvetica, sans-serif', 'font-size': 11, fill: '#425563'
        });
        button.addEventListener('pointerdown', function (event) { event.stopPropagation(); });
        button.addEventListener('click', function () { redraw(fullView); });
        frame.plot.appendChild(button);
      }
    }

    if (typeof opts.onLassoSelect !== 'function') { return; }

    var lasso = null;
    var axisDrag = null;
    var nextFrame = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };

    function discardAxisDrag() {
      if (axisDrag && axisDrag.rect && axisDrag.rect.parentNode) {
        axisDrag.rect.parentNode.removeChild(axisDrag.rect);
      }
      axisDrag = null;
    }

    function discardLasso() {
      if (lasso && lasso.path && lasso.path.parentNode) {
        lasso.path.parentNode.removeChild(lasso.path);
      }
      lasso = null;
    }

    function drawLasso(current) {
      current.queued = false;
      if (lasso !== current) { return; }
      current.path.setAttribute('d', current.d + ' Z');
    }

    svg.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) { return; }
      hideTip();
      // getScreenCTM forces a layout, so resolve it once per drag
      var matrix = screenToSvg();
      var p = plotPoint(event, matrix);
      if (p.x >= 0 && p.x <= plotWidth && p.y >= plotHeight &&
          p.y <= plotHeight + frame.labelBand) {
        axisDrag = { id: event.pointerId, matrix: matrix, start: p.x, end: p.x, rect: null };
        if (svg.setPointerCapture) { svg.setPointerCapture(event.pointerId); }
        event.preventDefault();
        return;
      }
      if (!p.inside) { return; }
      lasso = {
        id: event.pointerId, matrix: matrix, points: [[p.x, p.y]],
        d: 'M ' + p.x + ' ' + p.y, path: null, queued: false
      };
    });

    svg.addEventListener('pointermove', function (event) {
      if (axisDrag && event.pointerId === axisDrag.id) {
        axisDrag.end = clamp(plotPoint(event, axisDrag.matrix).x, 0, plotWidth);
        if (!axisDrag.rect) {
          axisDrag.rect = svgEl('rect', {
            y: 0, height: plotHeight, fill: 'rgba(0,94,184,0.12)',
            stroke: COLOURS.BLUE, 'stroke-width': 1, 'pointer-events': 'none'
          });
          frame.plot.appendChild(axisDrag.rect);
        }
        axisDrag.rect.setAttribute('x', Math.min(axisDrag.start, axisDrag.end));
        axisDrag.rect.setAttribute('width', Math.abs(axisDrag.end - axisDrag.start));
        event.preventDefault();
        return;
      }
      if (!lasso || event.pointerId !== lasso.id) { return; }
      var p = plotPoint(event, lasso.matrix);
      var x = clamp(p.x, 0, plotWidth);
      var y = clamp(p.y, 0, plotHeight);
      var last = lasso.points[lasso.points.length - 1];
      var moved = Math.abs(x - last[0]) + Math.abs(y - last[1]);
      if (!lasso.path) {
        // A small wobble is still a click, not a lasso
        if (moved < 6) { return; }
        lasso.path = svgEl('path', {
          fill: 'rgba(0,94,184,0.08)', stroke: COLOURS.BLUE,
          'stroke-width': 1, 'stroke-dasharray': '4,3'
        });
        frame.plot.appendChild(lasso.path);
        if (svg.setPointerCapture) { svg.setPointerCapture(event.pointerId); }
      } else if (moved < 3) {
        return;
      }
      lasso.points.push([x, y]);
      lasso.d += ' L ' + x + ' ' + y;
      if (!lasso.queued) {
        lasso.queued = true;
        nextFrame(drawLasso.bind(null, lasso));
      }
      event.preventDefault();
    });

    svg.addEventListener('pointerup', function (event) {
      if (axisDrag && event.pointerId === axisDrag.id) {
        var start = axisDrag.start;
        var end = clamp(plotPoint(event, axisDrag.matrix).x, 0, plotWidth);
        discardAxisDrag();
        var first = Math.min(start, end);
        var last = Math.max(start, end);
        var tolerance = plotWidth * 1e-7;
        var indices = [];
        for (var index = frame.lo; index <= frame.hi; index++) {
          var pointX = frame.xScale(index);
          if (pointX >= first - tolerance && pointX <= last + tolerance &&
              pointX >= 0 && pointX <= plotWidth) {
            indices.push(index);
          }
        }
        if (!indices.length && Math.abs(end - start) < 6) {
          var nearest = Math.round(frame.view.start + start / plotWidth * (frame.view.end - frame.view.start));
          if (nearest >= 0 && nearest < n && frame.xScale(nearest) >= 0 && frame.xScale(nearest) <= plotWidth) {
            indices.push(nearest);
          }
        }
        if (indices.length) { opts.onLassoSelect(indices); }
        event.preventDefault();
        return;
      }
      if (!lasso || event.pointerId !== lasso.id) { return; }
      var done = lasso;
      discardLasso();
      if (!done.path) { return; }

      frame.interaction.suppressClick = true;
      setTimeout(function () { frame.interaction.suppressClick = false; }, 0);

      var picked = [];
      var isPicked = {};
      for (var i = frame.lo; i <= frame.hi; i++) {
        var py = frame.yScale(analysis.values[i]);
        if (isFinite(py) && pointInPolygon(frame.xScale(i), py, done.points)) {
          picked.push(i);
          isPicked[i] = true;
        }
      }
      if (!picked.length) { return; }

      // Show the selection straight away; Qlik's recalculation repaints later
      frame.pointNodes.forEach(function (node, index) {
        if (node) { node.setAttribute('opacity', isPicked[index] ? 1 : 0.25); }
      });
      // Let the browser paint that feedback before Qlik's selection work starts
      nextFrame(function () {
        setTimeout(function () { opts.onLassoSelect(picked); }, 0);
      });
    });

    svg.addEventListener('pointercancel', function () { discardAxisDrag(); discardLasso(); });
  }

  function legendItem(parent, x, y, colour, label, shape) {
    if (shape === 'line') {
      parent.appendChild(svgEl('line', {
        x1: x, y1: y, x2: x + 14, y2: y, stroke: colour, 'stroke-width': 2
      }));
    } else {
      parent.appendChild(svgEl('circle', { cx: x + 7, cy: y, r: 4, fill: colour }));
    }
    text(parent, label, {
      x: x + 20, y: y + 4,
      'font-family': 'Arial, Helvetica, sans-serif',
      'font-size': 11, fill: '#425563'
    });
  }

  /**
   * Render an NHS MDC SPC chart.
   *
   * @param {HTMLElement} element Container element (emptied before drawing).
   * @param {Object} analysis Output of `engine.analyse`.
   * @param {Object} options Rendering options:
   *   labels, width, height, title, decimals, formatValue, showControlLimits,
   *   showWarningLimits, showZoneC, showCentreLine, showTargetLine,
   *   showLegend, showIcons, onPointClick, valueLabel, view ({start, end}
   *   zoom window in point indices), onViewChange, onLassoSelect, interactive.
   *
   * Charts with no improvement direction (`analysis.isMdc === false`) are not
   * Making Data Count charts, so only the variation icon is drawn for them.
   */
  function renderChart(element, analysis, options) {
    var opts = options || {};
    clearElement(element);

    var labels = opts.labels || [];
    var fmt = formatterFor(opts);
    var width = Math.max(opts.width || element.clientWidth || 600, 240);
    var height = Math.max(opts.height || element.clientHeight || 360, 180);
    var isRun = analysis.chartType === 'run';
    var isMdc = analysis.isMdc !== false;
    var showIcons = opts.showIcons !== false;

    // Reserve room for the rotated period labels so the legend and icons sit
    // clear of them however long the labels are.
    var labelBand = LABEL_BAND_MIN;
    labels.forEach(function (label) {
      var length = label === null || label === undefined ? 0 : String(label).length;
      labelBand = Math.max(labelBand, LABEL_OFFSET + length * LABEL_CHAR_WIDTH * LABEL_SIN);
    });
    labelBand = Math.min(Math.round(labelBand), LABEL_BAND_MAX);

    // The generated stamp shares the legend row, so it is part of the SVG and
    // therefore included when the chart is exported to PNG / PDF.
    var chartStamp = stampFor(opts);
    var hasLegendRow = opts.showLegend !== false || !!chartStamp;
    var footerHeight = (hasLegendRow ? LEGEND_HEIGHT : 0) +
      (showIcons ? ICON_ROW_HEIGHT : 0);

    var margin = {
      top: opts.title ? 38 : 14,
      right: 16,
      bottom: labelBand + footerHeight + 8,
      left: 62
    };
    var plotWidth = Math.max(width - margin.left - margin.right, 80);
    var plotHeight = Math.max(height - margin.top - margin.bottom, 80);

    var svg = svgEl('svg', {
      width: '100%',
      height: '100%',
      viewBox: '0 0 ' + width + ' ' + height,
      preserveAspectRatio: 'xMidYMid meet',
      class: 'nhs-mdc-chart'
    });
    svg.style.backgroundColor = '#FFFFFF';
    element.appendChild(svg);

    if (opts.title) {
      text(svg, opts.title, {
        x: width / 2, y: 26, 'text-anchor': 'middle',
        'font-family': 'Arial, Helvetica, sans-serif',
        'font-size': 15, 'font-weight': 'bold', fill: '#231F20'
      });
    }

    var plot = svgEl('g', { transform: 'translate(' + margin.left + ',' + margin.top + ')' });
    svg.appendChild(plot);

    // ---- scales -----------------------------------------------------------
    var values = analysis.values;
    var n = values.length;
    var view = clampView(opts.view, n);
    var zoomed = view.start > 0 || view.end < Math.max(n - 1, 1);
    var lo = Math.max(Math.floor(view.start), 0);
    var hi = Math.min(Math.ceil(view.end), n - 1);
    // The y axis fits the points currently in view
    var visible = function (series) {
      return Array.isArray(series) ? series.slice(lo, hi + 1) : (series || []);
    };

    var candidates = visible(values);
    if (analysis.mean) { candidates = candidates.concat(visible(analysis.mean)); }
    if (!isRun && opts.showControlLimits !== false) {
      candidates = candidates.concat(visible(analysis.ucl), visible(analysis.lcl));
    }
    if (opts.showWarningLimits) {
      candidates = candidates.concat(visible(analysis.uwl), visible(analysis.lwl));
    }
    if (opts.showZoneC) {
      candidates = candidates.concat(visible(analysis.uzc), visible(analysis.lzc));
    }
    if (opts.showTargetLine !== false && analysis.target !== null) {
      candidates = candidates.concat(visible(analysis.target));
    }
    candidates = candidates.filter(function (v) { return typeof v === 'number' && isFinite(v); });

    var yMin = Math.min.apply(null, candidates);
    var yMax = Math.max.apply(null, candidates);
    var pad = (yMax - yMin) * 0.08 || Math.abs(yMax || 1) * 0.1 || 1;
    yMin -= pad;
    yMax += pad;

    var xScale = linearScale([view.start, view.end], [0, plotWidth]);
    var yScale = linearScale([yMin, yMax], [plotHeight, 0]);

    // ---- gridlines & axes -------------------------------------------------
    var ticks = niceTicks(yMin, yMax, 5);
    ticks.forEach(function (tick) {
      var y = yScale(tick);
      plot.appendChild(svgEl('line', {
        x1: 0, y1: y, x2: plotWidth, y2: y, stroke: COLOURS.PALE_GREY, 'stroke-width': 1
      }));
      text(plot, fmt(tick), {
        x: -8, y: y + 4, 'text-anchor': 'end',
        'font-family': 'Arial, Helvetica, sans-serif', 'font-size': 11, fill: '#425563'
      });
    });

    plot.appendChild(svgEl('line', {
      x1: 0, y1: plotHeight, x2: plotWidth, y2: plotHeight,
      stroke: '#768692', 'stroke-width': 1
    }));
    plot.appendChild(svgEl('line', {
      x1: 0, y1: 0, x2: 0, y2: plotHeight, stroke: '#768692', 'stroke-width': 1
    }));

    if (opts.interactive !== false && typeof opts.onLassoSelect === 'function') {
      var axisHitArea = svgEl('rect', {
        x: 0, y: plotHeight, width: plotWidth, height: labelBand,
        fill: 'transparent', class: 'nhs-mdc-axis-selection'
      });
      axisHitArea.style.cursor = 'crosshair';
      axisHitArea.style.touchAction = 'none';
      plot.appendChild(axisHitArea);
    }

    // ---- x labels ---------------------------------------------------------
    var maxLabels = Math.max(Math.floor(plotWidth / 70), 2);
    var labelStep = Math.max(Math.ceil((hi - lo + 1) / maxLabels), 1);
    // Anchored to multiples of the step so labels don't jump while panning
    for (var li = Math.ceil(lo / labelStep) * labelStep; li <= hi; li += labelStep) {
      if (xScale(li) < -0.5 || xScale(li) > plotWidth + 0.5) { continue; }
      var label = labels[li] === undefined || labels[li] === null ? String(li + 1) : String(labels[li]);
      var tick = text(plot, label, {
        x: xScale(li), y: plotHeight + 16,
        'text-anchor': 'end',
        transform: 'rotate(-40 ' + xScale(li) + ' ' + (plotHeight + 16) + ')',
        'font-family': 'Arial, Helvetica, sans-serif', 'font-size': 10, fill: '#425563'
      });
      tick.style.touchAction = 'none';
      tooltip(tick, label);
    }

    // ---- data layer, clipped to the plot so zoomed-out-of-view data is hidden
    var clipId = 'nhs-mdc-clip-' + (++clipCounter);
    var defs = svgEl('defs');
    var clip = svgEl('clipPath', { id: clipId });
    // Unzoomed, leave room for the edge points' radius
    var edge = zoomed ? 0 : 6;
    clip.appendChild(svgEl('rect', {
      x: -edge, y: -6, width: plotWidth + 2 * edge, height: plotHeight + 12
    }));
    defs.appendChild(clip);
    svg.insertBefore(defs, svg.firstChild);
    var layer = svgEl('g', { 'clip-path': 'url(#' + clipId + ')' });
    plot.appendChild(layer);

    // ---- limits -----------------------------------------------------------
    if (!isRun && opts.showControlLimits !== false) {
      drawLimitSeries(layer, xScale, yScale, analysis.ucl, COLOURS.DARK_BLUE, '6,4', 1);
      drawLimitSeries(layer, xScale, yScale, analysis.lcl, COLOURS.DARK_BLUE, '6,4', 1);
    }
    if (!isRun && opts.showWarningLimits) {
      drawLimitSeries(layer, xScale, yScale, analysis.uwl, COLOURS.DARK_BLUE, '2,3', 1);
      drawLimitSeries(layer, xScale, yScale, analysis.lwl, COLOURS.DARK_BLUE, '2,3', 1);
    }
    if (!isRun && opts.showZoneC) {
      drawLimitSeries(layer, xScale, yScale, analysis.uzc, COLOURS.LIGHT_BLUE, '1,3', 1);
      drawLimitSeries(layer, xScale, yScale, analysis.lzc, COLOURS.LIGHT_BLUE, '1,3', 1);
    }
    if (opts.showCentreLine !== false) {
      drawLimitSeries(layer, xScale, yScale, analysis.mean, COLOURS.BLUE, null, 2);
    }
    if (opts.showTargetLine !== false && analysis.target !== null) {
      if (Array.isArray(analysis.target)) {
        drawLimitSeries(layer, xScale, yScale, analysis.target, COLOURS.WARM_YELLOW, '8,4', 1.6);
      } else {
        var ty = yScale(analysis.target);
        layer.appendChild(svgEl('line', {
          x1: 0, y1: ty, x2: plotWidth, y2: ty,
          stroke: COLOURS.WARM_YELLOW, 'stroke-width': 1.6, 'stroke-dasharray': '8,4'
        }));
      }
    }

    // ---- series -----------------------------------------------------------
    if (values.length > 1) {
      var d = '';
      for (var i = 0; i < values.length; i++) {
        d += (i === 0 ? 'M ' : ' L ') + xScale(i) + ' ' + yScale(values[i]);
      }
      layer.appendChild(svgEl('path', {
        d: d, fill: 'none', stroke: '#A8B0B5', 'stroke-width': 1.2
      }));
    }

    var interaction = { suppressClick: false };
    var pointNodes = [];
    var ruleNames = { rule1: 'R1 astronomical', rule2: 'R2 shift', rule3: 'R3 trend', rule4: 'R4 two-in-three' };
    values.forEach(function (value, index) {
      if (index < lo || index > hi) { return; }
      var triggered = [];
      Object.keys(ruleNames).forEach(function (rule) {
        if (analysis.signals[rule] && analysis.signals[rule][index]) {
          triggered.push(ruleNames[rule]);
        }
      });

      var point = svgEl('circle', {
        cx: xScale(index),
        cy: yScale(value),
        r: analysis.signals.specialCause[index] ? 5 : 4,
        fill: analysis.colours[index],
        stroke: '#FFFFFF',
        'stroke-width': 1
      });

      var labelText = labels[index] === undefined || labels[index] === null
        ? 'Point ' + (index + 1)
        : String(labels[index]);
      tooltip(point, labelText + ': ' + fmt(value) + (opts.valueLabel ? ' (' + opts.valueLabel + ')' : '') +
        '\nCentre line: ' + fmt(analysis.mean[index]) +
        (analysis.ucl ? '\nUCL: ' + fmt(analysis.ucl[index]) : '') +
        (analysis.lcl ? '\nLCL: ' + fmt(analysis.lcl[index]) : '') +
        (triggered.length ? '\nSignals: ' + triggered.join(', ') : ''));

      if (typeof opts.onPointClick === 'function') {
        point.style.cursor = 'pointer';
        point.setAttribute('tabindex', '0');
        point.setAttribute('role', 'button');
        point.setAttribute('aria-label', labelText + ': ' + fmt(value));
        point.addEventListener('click', function () {
          if (!interaction.suppressClick) { opts.onPointClick(index); }
        });
        point.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            opts.onPointClick(index);
          }
        });
      }

      pointNodes[index] = point;
      layer.appendChild(point);
    });

    // ---- rebase phase separators -----------------------------------------
    if (analysis.rebasePhase) {
      for (var r = 1; r < analysis.rebasePhase.length; r++) {
        if (analysis.rebasePhase[r] !== analysis.rebasePhase[r - 1]) {
          var x = (xScale(r - 1) + xScale(r)) / 2;
          layer.appendChild(svgEl('line', {
            x1: x, y1: 0, x2: x, y2: plotHeight,
            stroke: COLOURS.GREY, 'stroke-width': 1, 'stroke-dasharray': '3,3'
          }));
        }
      }
    }

    // ---- footer: icons, then legend + stamp ------------------------------
    // Anchored below the rotated period labels so neither the legend nor the
    // icons overlap them, however long the labels are.
    var footer = svgEl('g', {
      transform: 'translate(' + margin.left + ',' +
        (margin.top + plotHeight + labelBand + 4) + ')'
    });
    svg.appendChild(footer);
    var legendY = showIcons ? ICON_ROW_HEIGHT : 0;

    // Bottom right of the chart; the legend is fitted into the space left of it
    var stampWidth = 0;
    if (chartStamp) {
      var stampNode = text(footer, chartStamp, {
        x: plotWidth + margin.right - 4, y: legendY + 10, 'text-anchor': 'end',
        'font-family': 'Arial, Helvetica, sans-serif',
        'font-size': 9, fill: '#768692'
      });
      tooltip(stampNode, opts.stampTooltip || BUILD_LABEL);
      stampWidth = chartStamp.length * 5 + 12;
    }
    var legendSpace = Math.max(plotWidth + margin.right - stampWidth, plotWidth * 0.5);

    if (opts.showLegend !== false) {
      var legendItems = analysis.isMdc === false
        ? [
          { colour: engine.POINT_COLOURS.COMMON_CAUSE_PLAIN, label: 'Common cause' },
          { colour: engine.POINT_COLOURS.SPECIAL_CAUSE, label: 'Special cause' }
        ]
        : [
          { colour: engine.POINT_COLOURS.COMMON_CAUSE, label: 'Common cause' },
          { colour: engine.POINT_COLOURS.IMPROVEMENT, label: 'Improvement' },
          { colour: engine.POINT_COLOURS.CONCERN, label: 'Concern' }
        ];
      if (!isRun && opts.showControlLimits !== false) {
        legendItems.push({ colour: COLOURS.DARK_BLUE, label: 'Control limits', type: 'line' });
      }
      if (!isRun && opts.showWarningLimits) {
        legendItems.push({ colour: COLOURS.DARK_BLUE, label: 'Warning limits', type: 'line' });
      }
      if (!isRun && opts.showZoneC) {
        legendItems.push({ colour: COLOURS.LIGHT_BLUE, label: 'Zone C (1 sigma)', type: 'line' });
      }
      if (opts.showTargetLine !== false && analysis.target !== null) {
        legendItems.push({ colour: COLOURS.WARM_YELLOW, label: 'Target', type: 'line' });
      }

      // Lay the entries out from their own widths rather than fixed columns,
      // then shrink the row if it would run past the plot area.
      var cursor = 0;
      legendItems.forEach(function (item) {
        item.x = cursor;
        cursor += 26 + item.label.length * 6 + 16;
      });
      var legendScale = cursor > legendSpace && cursor > 0 ? legendSpace / cursor : 1;
      legendItems.forEach(function (item) {
        legendItem(footer, Math.floor(item.x * legendScale), legendY + 6, item.colour, item.label, item.type);
      });
    }

    if (showIcons) {
      var iconRow = svgEl('g', { transform: 'translate(0,0)' });
      footer.appendChild(iconRow);

      var iconX = 0;
      var placeIcon = function (node, label) {
        node.setAttribute('transform', 'translate(' + iconX + ',0)');
        tooltip(node, label);
        iconRow.appendChild(node);
        iconX += ICON_SIZE + ICON_GAP;
      };

      if (isMdc) {
        placeIcon(
          improvementDirectionIcon(analysis.improvementDirection, ICON_SIZE),
          directionLabel(analysis.improvementDirection)
        );
      }
      placeIcon(variationIcon(analysis.variation, ICON_SIZE), analysis.variationLabel);
      if (isMdc) {
        placeIcon(assuranceIcon(analysis.assurance, ICON_SIZE), analysis.assuranceLabel);
        placeIcon(
          complianceIcon(!!(analysis.mdcCompliance && analysis.mdcCompliance.compliant), ICON_SIZE),
          complianceLabel(analysis.mdcCompliance)
        );
      }

      text(iconRow, isMdc
        ? analysis.variationLabel + ' \u00b7 ' + analysis.assuranceLabel
        : analysis.variationLabel, {
        x: iconX + 4, y: 20, 'font-family': 'Arial, Helvetica, sans-serif',
        'font-size': 11, fill: '#425563'
      });
    }

    var warningY = margin.top + 12;
    if (!analysis.hasEnoughData) {
      text(svg, 'Warning: SPC needs at least ' + engine.SPC_MIN_DATA_POINTS +
        ' data points (' + analysis.pointCount + ' supplied) \u2014 results may be unreliable.', {
        x: margin.left, y: warningY,
        'font-family': 'Arial, Helvetica, sans-serif', 'font-size': 11,
        'font-weight': 'bold', fill: COLOURS.ORANGE
      });
      warningY += 14;
    }

    if (analysis.assumedDenominator) {
      text(svg, 'Warning: no denominator measure \u2014 limits assume ' +
        analysis.assumedDenominator + ' per period. Add the denominator as a second ' +
        'measure, or use an I chart.', {
        x: margin.left, y: warningY,
        'font-family': 'Arial, Helvetica, sans-serif', 'font-size': 11,
        'font-weight': 'bold', fill: COLOURS.ORANGE
      });
    }

    if (opts.interactive !== false) {
      attachInteractions(svg, element, analysis, opts, {
        n: n, view: view, zoomed: zoomed, lo: lo, hi: hi,
        margin: margin, plotWidth: plotWidth, plotHeight: plotHeight, labelBand: labelBand,
        xScale: xScale, yScale: yScale, plot: plot, interaction: interaction,
        pointNodes: pointNodes
      });
    }

    return svg;
  }

  // -------------------------------------------------------------------------
  // Summary table
  // -------------------------------------------------------------------------

  function iconCell(row, type, label, isVariation) {
    var cell = document.createElement('td');
    cell.className = 'nhs-mdc-cell nhs-mdc-cell--icon';
    tooltip(cell, label);
    var svg = svgEl('svg', { width: 30, height: 30, viewBox: '0 0 30 30' });
    svg.appendChild(isVariation ? variationIcon(type, 30) : assuranceIcon(type, 30));
    cell.appendChild(svg);
    row.appendChild(cell);
    return cell;
  }

  function textCell(row, content, align) {
    var cell = document.createElement('td');
    cell.className = 'nhs-mdc-cell';
    cell.style.textAlign = align || 'left';
    cell.textContent = content;
    row.appendChild(cell);
    return cell;
  }

  // A dynamic target is an array, in which case the last period's target applies.
  function latestTarget(analysis, fmt) {
    var target = analysis.target;
    if (Array.isArray(target)) { target = target[target.length - 1]; }
    return (target === null || target === undefined || !isFinite(target)) ? '' : fmt(target);
  }

  /**
   * Render an NHS MDC summary table.
   *
   * Columns mirror `abspc.plot.plot_mdc_summary_table`, with the addition of
   * the latest period so the data behind each row can be checked.
   *
   * @param {HTMLElement} element Container element.
   * @param {Array} rows Array of `{label, description, latestLabel, analysis, error}` objects.
   * @param {Object} options `decimals`, `formatValue`, `onRowClick`, `showDescription`.
   */
  function renderSummaryTable(element, rows, options) {
    var opts = options || {};
    clearElement(element);

    var fmt = formatterFor(opts);

    var table = document.createElement('table');
    table.className = 'nhs-mdc-summary-table';
    table.style.width = '100%';
    table.style.borderCollapse = 'collapse';
    table.style.fontFamily = 'Arial, Helvetica, sans-serif';
    table.style.fontSize = '12px';

    var headings = ['Measure'];
    if (opts.showDescription) { headings.push('Description'); }
    headings = headings.concat([
      '', 'Variation', '', 'Assurance', 'Target', 'Latest period', 'Latest value'
    ]);

    var thead = document.createElement('thead');
    var headRow = document.createElement('tr');
    headings.forEach(function (heading) {
      var th = document.createElement('th');
      th.textContent = heading;
      th.style.textAlign = 'left';
      th.style.padding = '6px 8px';
      th.style.borderBottom = '2px solid ' + COLOURS.BLUE;
      th.style.color = COLOURS.DARK_BLUE;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    rows.forEach(function (row) {
      var tr = document.createElement('tr');
      tr.style.borderBottom = '1px solid ' + COLOURS.PALE_GREY;

      textCell(tr, row.label);
      if (opts.showDescription) { textCell(tr, row.description || ''); }

      if (row.error || !row.analysis) {
        var errorCell = textCell(tr, row.error || 'No data');
        errorCell.colSpan = headings.length - (opts.showDescription ? 2 : 1);
        errorCell.style.color = COLOURS.ORANGE;
      } else {
        var analysis = row.analysis;
        iconCell(tr, analysis.variation, analysis.variationLabel, true);
        textCell(tr, analysis.variationLabel);
        iconCell(tr, analysis.assurance, analysis.assuranceLabel, false);
        textCell(tr, analysis.assuranceLabel);
        textCell(tr, latestTarget(analysis, fmt), 'right');
        textCell(tr, row.latestLabel || '', 'right');
        textCell(tr, fmt(analysis.latestValue), 'right');
      }

      if (typeof opts.onRowClick === 'function' && row.elemNumber !== undefined) {
        tr.style.cursor = 'pointer';
        tr.setAttribute('tabindex', '0');
        tr.addEventListener('click', function () { opts.onRowClick(row); });
        tr.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            opts.onRowClick(row);
          }
        });
      }

      tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    var wrapper = document.createElement('div');
    wrapper.style.width = '100%';
    wrapper.style.height = '100%';
    wrapper.style.display = 'flex';
    wrapper.style.flexDirection = 'column';
    var scroller = document.createElement('div');
    scroller.style.flex = '1 1 auto';
    scroller.style.minHeight = '0';
    scroller.style.overflow = 'auto';
    scroller.appendChild(table);
    wrapper.appendChild(scroller);
    var stamp = buildStampElement(opts);
    if (stamp) { wrapper.appendChild(stamp); }
    element.appendChild(wrapper);
    return table;
  }

  // -------------------------------------------------------------------------
  // Variation / assurance KPI tile
  // -------------------------------------------------------------------------

  /**
   * Render a single-measure KPI tile with the MDC variation and assurance
   * icons plus the latest value.
   */
  function renderIconKpi(element, analysis, options) {
    var opts = options || {};
    clearElement(element);

    var fmt = formatterFor(opts);

    var wrapper = document.createElement('div');
    wrapper.className = 'nhs-mdc-kpi';
    wrapper.style.fontFamily = 'Arial, Helvetica, sans-serif';
    wrapper.style.padding = '10px';
    wrapper.style.height = '100%';
    wrapper.style.boxSizing = 'border-box';
    wrapper.style.display = 'flex';
    wrapper.style.flexDirection = 'column';

    if (opts.title) {
      var titleEl = document.createElement('div');
      titleEl.textContent = opts.title;
      titleEl.style.fontSize = '13px';
      titleEl.style.fontWeight = 'bold';
      titleEl.style.color = COLOURS.DARK_BLUE;
      titleEl.style.marginBottom = '6px';
      wrapper.appendChild(titleEl);
    }

    var valueEl = document.createElement('div');
    valueEl.textContent = fmt(analysis.latestValue);
    valueEl.style.fontSize = '28px';
    valueEl.style.fontWeight = 'bold';
    valueEl.style.color = '#231F20';
    wrapper.appendChild(valueEl);

    var meta = document.createElement('div');
    meta.style.fontSize = '11px';
    meta.style.color = '#425563';
    meta.style.marginBottom = '8px';
    meta.textContent = 'Mean ' + fmt(analysis.mean[analysis.mean.length - 1]) +
      ' \u2022 ' + analysis.pointCount + ' points \u2022 ' +
      (CHART_TYPE_LABELS[analysis.chartType] || analysis.chartType);
    wrapper.appendChild(meta);

    var iconRow = document.createElement('div');
    iconRow.style.display = 'flex';
    iconRow.style.alignItems = 'center';
    iconRow.style.gap = '14px';

    // Without an improvement direction the tile is not a Making Data Count
    // chart, so only the variation icon applies.
    var kpiIcons = analysis.isMdc === false
      ? [{ type: analysis.variation, label: analysis.variationLabel, kind: 'variation' }]
      : [
      {
        type: analysis.improvementDirection,
        label: directionLabel(analysis.improvementDirection),
        kind: 'direction'
      },
      { type: analysis.variation, label: analysis.variationLabel, kind: 'variation' },
      { type: analysis.assurance, label: analysis.assuranceLabel, kind: 'assurance' },
      {
        type: !!(analysis.mdcCompliance && analysis.mdcCompliance.compliant),
        label: complianceLabel(analysis.mdcCompliance),
        kind: 'compliance'
      }
    ];

    kpiIcons.forEach(function (item) {
      var cell = document.createElement('div');
      cell.style.display = 'flex';
      cell.style.alignItems = 'center';
      cell.style.gap = '6px';
      tooltip(cell, item.label);

      var svg = svgEl('svg', { width: 34, height: 34, viewBox: '0 0 34 34' });
      if (item.kind === 'variation') {
        svg.appendChild(variationIcon(item.type, 34));
      } else if (item.kind === 'assurance') {
        svg.appendChild(assuranceIcon(item.type, 34));
      } else if (item.kind === 'compliance') {
        svg.appendChild(complianceIcon(item.type, 34));
      } else {
        svg.appendChild(improvementDirectionIcon(item.type, 34));
      }
      cell.appendChild(svg);

      if (opts.showLabels !== false && item.kind !== 'direction' && item.kind !== 'compliance') {
        var caption = document.createElement('span');
        caption.textContent = item.label;
        caption.style.fontSize = '11px';
        caption.style.color = '#425563';
        cell.appendChild(caption);
      }

      iconRow.appendChild(cell);
    });

    if (analysis.isMdc === false) {
      var note = document.createElement('div');
      note.textContent =
        'No improvement direction set \u2014 plain SPC, not a Making Data Count chart.';
      note.style.fontSize = '11px';
      note.style.color = '#425563';
      iconRow.appendChild(note);
    }

    wrapper.appendChild(iconRow);
    var kpiStamp = buildStampElement(opts);
    if (kpiStamp) {
      kpiStamp.style.padding = '0';
      kpiStamp.style.marginTop = 'auto';
      wrapper.appendChild(kpiStamp);
    }
    element.appendChild(wrapper);
    return wrapper;
  }

  return {
    CHART_TYPE_LABELS: CHART_TYPE_LABELS,
    formatNumber: formatNumber,
    clearElement: clearElement,
    renderMessage: renderMessage,
    renderChart: renderChart,
    renderSummaryTable: renderSummaryTable,
    renderIconKpi: renderIconKpi,
    variationIcon: variationIcon,
    assuranceIcon: assuranceIcon,
    complianceIcon: complianceIcon
  };
}));
