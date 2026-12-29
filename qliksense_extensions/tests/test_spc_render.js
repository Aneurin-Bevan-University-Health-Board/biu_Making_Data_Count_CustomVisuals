'use strict';

const assert = require('assert');

class Element {
  constructor(name) {
    this.name = name;
    this.attributes = {};
    this.children = [];
    this.listeners = {};
    this.style = {};
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] || null; }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  insertBefore(child, before) {
    child.parentNode = this;
    this.children.splice(this.children.indexOf(before), 0, child);
  }
  get firstChild() { return this.children[0] || null; }
  addEventListener(name, handler) {
    if (!this.listeners[name]) { this.listeners[name] = []; }
    this.listeners[name].push(handler);
  }
  dispatch(name, x, y) {
    (this.listeners[name] || []).forEach(handler => handler({
      button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {}
    }));
  }
  createSVGPoint() { return { matrixTransform() { return { x: this.x, y: this.y }; } }; }
  getScreenCTM() { return { inverse() { return {}; } }; }
  setPointerCapture() {}
}

global.document = {
  createElementNS(namespace, name) { return new Element(name); },
  createElement(name) { return new Element(name); },
  getElementById() { return null; }
};
global.window = { requestAnimationFrame(callback) { callback(); } };

const engine = require('../shared/spc-engine.js');
const render = require('../shared/spc-render.js');
const values = Array.from({ length: 30 }, (_, index) => 10 + index % 3);
const analysis = engine.analyse(values, {
  chartType: 'xmr', autoRebase: true, baseline: 15, improvementDirection: 'high'
});

function descendants(node) {
  return [node].concat(...node.children.map(descendants));
}

function chart(options) {
  const selections = [];
  const container = new Element('div');
  const svg = render.renderChart(container, analysis, Object.assign({
    labels: values.map((value, index) => 'Period ' + (index + 1)),
    width: 800, height: 420, showBuildStamp: false,
    onLassoSelect(indices) { selections.push(indices); }
  }, options));
  return { svg, selections };
}

function selectRange(svg, start, end) {
  const x = fraction => 62 + 722 * fraction;
  const axis = descendants(svg).find(node => node.attributes.class === 'nhs-mdc-axis-selection');
  const y = 14 + Number(axis.attributes.y) + 8;
  svg.dispatch('pointerdown', x(start), y);
  svg.dispatch('pointermove', x(end), y);
  svg.dispatch('pointerup', x(end), y);
}

const full = chart();
selectRange(full.svg, 0.21, 0.49);
selectRange(full.svg, 0.78, 0.52);
selectRange(full.svg, 0.34, 0.34);
assert.deepStrictEqual(full.selections, [
  [7, 8, 9, 10, 11, 12, 13, 14],
  [16, 17, 18, 19, 20, 21, 22],
  [10]
]);
assert.ok(analysis.calcPeriod.some(value => !value));
assert.strictEqual(descendants(full.svg).filter(node => node.attributes['stroke-opacity']).length, 0);
assert.strictEqual(descendants(full.svg).filter(node => node.attributes['stroke-dasharray'] === '6,4').length, 2);

const zoomed = chart({ view: { start: 10, end: 20 } });
selectRange(zoomed.svg, 0.2, 0.8);
assert.deepStrictEqual(zoomed.selections, [[12, 13, 14, 15, 16, 17, 18]]);

const disabled = chart({ onLassoSelect: null });
assert.ok(!descendants(disabled.svg).some(node => node.attributes.class === 'nhs-mdc-axis-selection'));
process.stdout.write('Renderer: axis selection, zoom, disabled interaction and full-opacity limits passed.\n');