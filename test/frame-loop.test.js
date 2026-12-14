import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDom, FakeElement } from './fake-dom.js';
import { createEngine } from '../src/engine.js';
import { rawTokenKey } from '../src/read-tokens.js';

// The frame loop rests when nothing changes. No DOM in Node: the element is built on the fake page (test/fake-dom.js),
// with a fake requestAnimationFrame (a queue and a counter), a fake getComputedStyle, the real engine and fake timers.
// _draw and _applySkin are stubs. Node has no HTMLElement, so a small one is set before the game file is loaded.
const dom = createDom();
FakeElement.prototype.getContext = () => ({});
Object.defineProperty(FakeElement.prototype, 'firstElementChild', { get() { return this.children[0] || null; } });
globalThis.document = { hidden: false, createElement: (tag) => new FakeElement(tag, dom) };
globalThis.HTMLElement = class {
  attachShadow() { this.root = new FakeElement('root', dom); return this.root; }
  get shadowRoot() { return this.root; }
};
const { SnakeGameElement } = await import('../src/snake-game.js');
const source = readFileSync(new URL('../src/snake-game.js', import.meta.url), 'utf8');

let queue;
let asked; // every requestAnimationFrame call
let cancelled;
let styleValue;
let hidden;

beforeEach(() => {
  queue = new Map();
  asked = 0;
  cancelled = 0;
  styleValue = 'a';
  hidden = false;
  mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.requestAnimationFrame = (fn) => { asked += 1; queue.set(asked, fn); return asked; };
  globalThis.cancelAnimationFrame = (id) => { if (id) cancelled += 1; queue.delete(id); };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => styleValue });
  Object.defineProperty(globalThis.document, 'hidden', { get: () => hidden, configurable: true });
});
afterEach(() => mock.timers.reset());

// Runs the frame that is waiting (if any) at time `now`. Returns true if there was one.
function runFrame(now) {
  const [id, fn] = [...queue][0] || [];
  if (!id) return false;
  queue.delete(id);
  fn(now);
  return true;
}
// Runs frames until none is waiting. Returns how many ran (stops at 100 to avoid an endless loop).
function drain(start = 1000, step = 16) {
  let n = 0;
  while (n < 100 && runFrame(start + n * step)) n += 1;
  return n;
}

function make({ attrs = {}, paused = false, reduced = false } = {}) {
  const game = new SnakeGameElement();
  const calls = { draw: 0, measure: 0 };
  const options = { transitions: 'on', grid: 'dots', snake: 'taper', food: 'circle', 'food-halo': 'soft', intro: 'wave', ...attrs };
  Object.assign(game, {
    _open: true,
    _raf: 0,
    _check: 0,
    _offscreen: false,
    _reduced: reduced,
    _tokens: { duration: 180, introDuration: 900 },
    _introEnd: 0,
    _introStart: -Infinity,
    _ghost: null,
    _foodBorn: -Infinity,
    _nextStep: 0,
    _w: 100,
    _h: 100,
    _best: 0,
    _offs: [],
    _frameKind: 'inline',
    _option: (name) => options[name],
    _text: () => '',
    _gameOverText: () => 'over',
    _applySkin() {},
    _loadTokens() {},
    _relayout() {},
    _draw() { calls.draw += 1; },
    _measure() { calls.measure += 1; },
    _emit() {},
    _announce() {},
    _saveBest() {},
    _offerAddon() {},
    getAttribute: () => null,
  });
  game._rawKey = rawTokenKey(game);
  const engine = createEngine({ cols: 10, rows: 10 });
  game._engine = engine;
  game._hookEngine(engine);
  if (paused) engine.pause();
  return { game, engine, calls };
}

test('running: every frame asks for the next one', () => {
  const { game } = make();
  game._wake();
  for (let i = 0; i < 5; i += 1) {
    assert.equal(queue.size, 1, `frame ${i}`);
    assert.notEqual(game._raf, 0);
    runFrame(1000 + i * 16);
  }
  assert.equal(queue.size, 1);
});

test('paused with nothing animating: one frame, then none, and the check is scheduled', () => {
  const { game, calls } = make({ paused: true });
  assert.equal(queue.size, 1, 'pausing wakes the game for one frame');
  assert.equal(drain(), 1);
  assert.equal(calls.draw, 1);
  assert.equal(game._raf, 0);
  assert.notEqual(game._check, 0);
  const before = asked;
  mock.timers.tick(5);
  assert.equal(asked, before);
});

test('an animation not finished (ghost, food, intro) keeps the loop going to its end, plus one frame', () => {
  const { game } = make({ paused: true });
  drain(); // settle
  game._ghost = { x: 0, y: 0, time: 1000 };
  game._wake();
  const frames = drain(1000, 60); // 1000, 1060, 1120, 1180, 1240: the ghost ends at 1180
  assert.equal(frames, 4);
  assert.equal(game._raf, 0);

  game._foodBorn = 5000;
  game._wake();
  assert.equal(drain(5000, 100), 3); // 5000, 5100, 5200: ends at 5180

  game._introEnd = 9000;
  game._wake();
  assert.ok(drain(8000, 500) >= 3);
});

test('with transitions off or reduced motion, a paused game stops at the first frame even with a recent ghost', () => {
  for (const config of [{ attrs: { transitions: 'off' } }, { reduced: true }]) {
    const { game } = make({ ...config, paused: true });
    game._ghost = { x: 0, y: 0, time: 1000 };
    assert.equal(drain(1000), 1);
    assert.equal(game._raf, 0);
  }
});

test('refreshStyles() at rest asks for one frame; three calls still one', () => {
  const { game } = make({ paused: true });
  drain();
  const before = asked;
  game.refreshStyles();
  game.refreshStyles();
  game.refreshStyles();
  assert.equal(asked - before, 1);
  assert.equal(game._rawKey, null);
  assert.equal(drain(), 1);
});

test('resume() wakes the loop again (through the UI update)', () => {
  const { game, engine } = make({ paused: true });
  drain();
  assert.equal(queue.size, 0);
  engine.resume();
  assert.equal(queue.size, 1);
  assert.equal(runFrame(2000), true);
  assert.equal(queue.size, 1, 'running: the next frame is already asked');
  assert.ok(game._open);
});

test('a changed attribute draws one frame; with the game closed, none', () => {
  const { game } = make({ paused: true });
  drain();
  const before = asked;
  game.attributeChangedCallback('grid', 'dots', 'lines');
  assert.equal(asked - before, 1);
  drain();
  game._open = false;
  const closed = asked;
  game.attributeChangedCallback('grid', 'lines', 'dots');
  assert.equal(asked, closed);
});

test('off screen, _wake() asks for nothing', () => {
  const { game } = make({ paused: true });
  drain();
  game._offscreen = true;
  const before = asked;
  game._wake();
  game.refreshStyles();
  assert.equal(asked, before);
});

test('leaving the screen pauses a running game and cancels the frame; coming back draws one frame, still paused, without a new intro', () => {
  const { game, engine } = make();
  game._introStart = 123;
  game._wake();
  assert.equal(queue.size, 1);
  game._onIntersect([{ isIntersecting: false }]);
  assert.equal(engine.getState().status, 'paused');
  assert.equal(queue.size, 0);
  assert.equal(game._raf, 0);
  assert.equal(game._offscreen, true);
  assert.equal(asked, 1, 'pausing off screen asked for no frame');
  assert.equal(drain(), 0);

  game._onIntersect([{ isIntersecting: true }]);
  assert.equal(queue.size, 1);
  assert.equal(engine.getState().status, 'paused');
  assert.equal(game._introStart, 123);
  drain();
  assert.equal(queue.size, 0);
});

test('the IO takes the last entry (the newest answer wins)', () => {
  const { game } = make({ paused: true });
  drain();
  game._onIntersect([{ isIntersecting: false }, { isIntersecting: true }]);
  assert.equal(game._offscreen, false);
  game._onIntersect([{ isIntersecting: true }, { isIntersecting: false }]);
  assert.equal(game._offscreen, true);
});

test('a hidden tab pauses; a visible tab draws one frame', () => {
  const { game, engine } = make();
  game._wake();
  hidden = true;
  game._onVisibility();
  assert.equal(engine.getState().status, 'paused');
  drain();
  assert.equal(queue.size, 0);
  hidden = false;
  const before = asked;
  game._onVisibility();
  assert.equal(asked - before, 1);
});

test('at rest, after 500 ms: the same styles draw nothing and look again; changed styles draw one frame', () => {
  const { game } = make({ paused: true });
  drain();
  const before = asked;
  mock.timers.tick(500);
  assert.equal(asked, before);
  assert.notEqual(game._check, 0, 'it looks again');
  mock.timers.tick(500);
  assert.equal(asked, before);

  styleValue = 'b';
  mock.timers.tick(500);
  assert.equal(asked - before, 1);
  assert.equal(game._check, 0);
  drain();
  assert.notEqual(game._check, 0, 'and rests again');
});

test('the check does not look again with the tab hidden or off screen', () => {
  for (const how of ['hidden', 'offscreen']) {
    const { game } = make({ paused: true });
    drain();
    if (how === 'hidden') hidden = true; else game._offscreen = true;
    mock.timers.tick(500);
    assert.equal(game._check, 0, how);
    hidden = false;
  }
});

test('without a size, the frame measures and does not ask for another; the RO measures and wakes', () => {
  const { game, calls } = make({ paused: true });
  drain();
  game._engine = null;
  game._w = 0;
  game._wake();
  assert.equal(drain(), 1);
  assert.equal(calls.measure, 1);
  assert.equal(game._raf, 0);
  assert.equal(game._check, 0);
  const ro = source.slice(source.indexOf('new ResizeObserver'), source.indexOf('this._observer.observe'));
  assert.ok(ro.includes('this._measure()') && ro.includes('this._wake()'));
});

test('_raf is zeroed first in _frame, and only _wake asks for frames', () => {
  const frame = source.slice(source.indexOf('  _frame = (now) => {'), source.indexOf('  _buildScene('));
  assert.ok(/_frame = \(now\) => \{\s*this\._raf = 0;/.test(frame));
  const asks = source.split('\n').filter((line) => line.includes('requestAnimationFrame(') && !line.trim().startsWith('//'));
  assert.equal(asks.length, 1);
  assert.ok(asks[0].includes('this._raf = requestAnimationFrame(this._frame)'));
  const wake = source.slice(source.indexOf('  _wake = () => {'), source.indexOf('  _rest() {'));
  assert.ok(wake.includes('requestAnimationFrame('));
});

test('the style or class of the tag and a motion change wake the game too', () => {
  assert.ok(/MutationObserver\(this\._wake\)/.test(source));
  assert.ok(/attributeFilter: \['style', 'class'\]/.test(source));
  const { game } = make({ paused: true });
  drain();
  const before = asked;
  game._onMotionChange({ matches: true });
  assert.equal(asked - before, 1);
  assert.equal(game._reduced, true);
  drain();
  const renderers = asked;
  game.renderers = { grid() {} };
  assert.equal(asked - renderers, 1);
});

test('an error in _draw is not swallowed; a running game keeps asking for frames, a paused one rests', () => {
  const running = make();
  running.game._draw = () => { throw new Error('boom'); };
  running.game._wake();
  assert.equal(queue.size, 1);
  assert.throws(() => runFrame(1000), /boom/);
  assert.equal(queue.size, 1, 'running: the next frame is asked, only one');
  assert.throws(() => runFrame(1016), /boom/);
  assert.equal(queue.size, 1);

  queue.clear(); // the first game is done; its pending frame would run with the next one
  const paused = make({ paused: true });
  drain();
  paused.game._draw = () => { throw new Error('boom'); };
  paused.game._wake();
  assert.throws(() => runFrame(2000), /boom/);
  assert.equal(queue.size, 0, 'paused: no frame');
  assert.equal(paused.game._raf, 0);
  assert.notEqual(paused.game._check, 0, 'and it rests, looking again');
});

test('an error in _loadTokens does not freeze a running game either', () => {
  const { game } = make();
  game._loadTokens = () => { throw new Error('tokens'); };
  game._rawKey = null;
  game._wake();
  assert.throws(() => runFrame(1000), /tokens/);
  assert.equal(queue.size, 1);
});

test('a skin registered late wakes a paused game with skin-palette off (the palette did not change)', () => {
  const { game } = make({ paused: true, attrs: { 'skin-palette': 'off' } });
  drain();
  let late = false;
  game._applySkin = function () { if (late) this._skin = { foods: [] }; };
  const before = asked;
  mock.timers.tick(500);
  assert.equal(asked, before, 'nothing changed yet');
  late = true;
  mock.timers.tick(500);
  assert.equal(asked - before, 1);
  assert.equal(drain(), 1);
});

test('changing the skin attribute with the game paused draws one frame', () => {
  const { game } = make({ paused: true });
  drain();
  const before = asked;
  game.attributeChangedCallback('skin', null, 'halloween');
  assert.equal(asked - before, 1);
  assert.equal(drain(), 1);
});
