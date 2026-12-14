import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SnakeGameElement } from '../src/snake-game.js';

// Focus given by code never scrolls the page (preventScroll), and open({ focus: false }) gives none.
// No DOM in Node, so the methods run on a stand-in (the same way as test/addon-hook.test.js).
const proto = SnakeGameElement.prototype;
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const NO_SCROLL = { preventScroll: true };

test('no .focus( call in the sources or in the generated files lacks preventScroll', () => {
  const bad = /\.focus\((?!NO_SCROLL\)|\{ preventScroll: true \}\))/;
  for (const file of ['src/snake-game.js', 'src/addons/leaderboard.js', 'addons/leaderboard.js', 'dist/snake-game.js']) {
    const lines = read(file).split('\n');
    lines.forEach((line, i) => assert.ok(!bad.test(line), `${file}:${i + 1}: ${line.trim()}`));
  }
});

// The stand-in for open(): everything that touches the page is a stub.
function openable({ kind = 'inline', connected = true } = {}) {
  const log = [];
  const board = { focus: (o) => log.push(o) };
  const game = Object.create(proto);
  const attrs = new Map();
  Object.assign(game, {
    _open: false,
    _frameKind: kind,
    _ui: { board },
    _prevFocus: null,
    _focusOnOpen: true,
    _wake() {},
    _ensureFrame() {},
    _loadBest: () => 0,
    _updateUi() {},
    _attachListeners() {},
    _measure() {},
    _prepare() {},
    _emit() {},
    _frameEl: { showModal() {} },
    hasAttribute: (n) => attrs.has(n),
    setAttribute: (n, v) => attrs.set(n, v),
  });
  Object.defineProperty(game, 'isConnected', { get: () => connected });
  return { game, log, attrs };
}
globalThis.document = { activeElement: null, hidden: false };
globalThis.requestAnimationFrame = () => 1;

test('open(): inline gives one focus, without scrolling', () => {
  const { game, log } = openable();
  game.open();
  assert.deepEqual(log, [NO_SCROLL]);
  assert.equal(game._focusOnOpen, true);
});

test('open({ focus: false }): inline gives no focus and remembers it; the previous focus is still recorded', () => {
  const { game, log } = openable();
  const before = { focus() {} };
  globalThis.document.activeElement = before;
  game.open({ focus: false });
  globalThis.document.activeElement = null;
  assert.equal(log.length, 0);
  assert.equal(game._focusOnOpen, false);
  assert.equal(game._prevFocus, before);
});

test('open({ focus: false }): the modal ignores it', () => {
  const { game, log } = openable({ kind: 'modal' });
  game.open({ focus: false });
  assert.deepEqual(log, [NO_SCROLL]);
  assert.equal(game._focusOnOpen, true);
});

test('open(): already open does nothing, and outside the page it only sets the attribute', () => {
  const opened = openable();
  opened.game._open = true;
  opened.game.open({ focus: false });
  assert.equal(opened.log.length, 0);
  assert.equal(opened.game._focusOnOpen, true);
  const outside = openable({ connected: false });
  outside.game.open();
  assert.equal(outside.attrs.has('open'), true);
  assert.equal(outside.game._open, false);
});

test('a paused first game (reduced motion) focuses "Play" only if the opening gave focus, and without scrolling', () => {
  const source = read('src/snake-game.js');
  const body = source.slice(source.indexOf('  _newGame(first) {'), source.indexOf('  _hookEngine(engine) {'));
  assert.ok(body.includes("status === 'paused' && this._focusOnOpen) this._ui.action.focus(NO_SCROLL)"));
});

// close(): the focus goes back only if it was inside the game.
function closable(activeElement) {
  const prevLog = [];
  const game = Object.create(proto);
  Object.assign(game, {
    _open: true,
    _prevFocus: { isConnected: true, focus: (o) => prevLog.push(o) },
    shadowRoot: { activeElement },
    _stop() { this._open = false; },
    _emit() {},
    hasAttribute: () => false,
  });
  return { game, prevLog };
}

test('close(): focus outside the game stays where it is', () => {
  const { game, prevLog } = closable(null);
  game.close();
  assert.equal(prevLog.length, 0);
  assert.equal(game._prevFocus, null);
});

test('close(): focus inside the game goes back to the element that had it, without scrolling', () => {
  const { game, prevLog } = closable({});
  game.close();
  assert.deepEqual(prevLog, [NO_SCROLL]);
});

test('close() reads where the focus is before stopping (stopping the dialog moves it)', () => {
  const source = read('src/snake-game.js');
  const body = source.slice(source.indexOf('  close() {'), source.indexOf('  toggle()'));
  assert.ok(body.indexOf('shadowRoot.activeElement') < body.indexOf('this._stop()'));
});

// Item 9: a tap or click on the paused board continues the game.
function pointer({ status = 'paused', target, pointerType = 'touch', button = 0 } = {}) {
  const log = { resume: 0, focus: [], captured: 0 };
  const game = Object.create(proto);
  Object.assign(game, {
    _anchor: null,
    _engine: { getState: () => ({ status }), resume() { log.resume += 1; } },
    _ui: { board: { focus: (o) => log.focus.push(o), setPointerCapture() { log.captured += 1; } } },
  });
  game._onPointerDown({ composedPath: () => [target], pointerType, button, clientX: 3, clientY: 4, pointerId: 1 });
  return { game, log };
}
const div = { tagName: 'DIV', closest: () => null };
const inButton = { tagName: 'SPAN', closest: (s) => (s === 'button' ? {} : null) };
const inAddon = { tagName: 'DIV', closest: (s) => (s === '.addon' ? {} : null) };

test('item 9: a touch on the paused board resumes once and still starts a swipe', () => {
  const { game, log } = pointer({ target: div });
  assert.equal(log.resume, 1);
  assert.deepEqual(log.focus, [NO_SCROLL]);
  assert.deepEqual(game._anchor, { x: 3, y: 4 });
});

test('item 9: a mouse click on the paused board resumes once, with no swipe', () => {
  const { game, log } = pointer({ target: div, pointerType: 'mouse' });
  assert.equal(log.resume, 1);
  assert.equal(game._anchor, null);
});

test('item 9: on a button (or inside one) nothing resumes: the click of the button does it, once', () => {
  assert.equal(pointer({ target: inButton }).log.resume, 0);
  assert.equal(pointer({ target: inButton, pointerType: 'mouse' }).log.resume, 0);
});

test('item 9: a finished game does not restart, a running one is not touched, the right button does not count', () => {
  assert.equal(pointer({ target: div, status: 'over' }).log.resume, 0);
  assert.equal(pointer({ target: div, status: 'won' }).log.resume, 0);
  assert.equal(pointer({ target: div, status: 'running' }).log.resume, 0);
  assert.equal(pointer({ target: div, button: 2, pointerType: 'mouse' }).log.resume, 0);
});

test('item 9: inside an addon box nothing happens, not even the focus', () => {
  const { log } = pointer({ target: inAddon });
  assert.equal(log.resume, 0);
  assert.equal(log.focus.length, 0);
});

test('item 9: the addon check comes before resume() in the code', () => {
  const body = read('src/snake-game.js');
  const start = body.indexOf('  _onPointerDown(e) {');
  const code = body.slice(start, body.indexOf('  _onPointerMove(e) {'));
  assert.ok(code.indexOf("closest('.addon')") < code.indexOf('resume()'));
});
