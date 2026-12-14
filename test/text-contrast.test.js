import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { TOKEN_DEFS, themeCSS } from '../src/theme.js';
import { contrastRatio } from '../demo/contrast.js';

// Every text of the game has at least 4.5:1 against what is behind it, in every skin, on a white page and on a black one.
// The values come from TOKEN_DEFS (the default look) and from the generated skin files (skins/), the ones the people load.
const MIN = 4.5;
const W = [255, 255, 255, 1];
const B = [0, 0, 0, 1];

// Reads #rgb, #rrggbb, rgb(r g b / a) and transparent. Returns [r, g, b, a].
function parse(color) {
  const text = color.trim().toLowerCase();
  if (text === 'transparent') return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (m) {
    const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(1);
  }
  m = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)$/.exec(text);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  throw new Error(`text-contrast: color not supported: ${color}`);
}

// `top` painted over `under` (an opaque color): the opaque result.
function over(top, under) {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1);
}

const defaults = Object.fromEntries(TOKEN_DEFS.filter((t) => t.kind === 'color').map((t) => [t.name, t.value]));

function loadSkin(file) {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(new URL(`../skins/${file}`, import.meta.url), 'utf8'), sandbox);
  const [name, skin] = sandbox.snakeGameSkins[0];
  return { name, palette: skin.palette };
}

const looks = [{ name: 'default', palette: {} }, ...readdirSync(new URL('../skins/', import.meta.url)).filter((f) => f.endsWith('.js')).sort().map(loadSkin)];
assert.deepEqual(looks.map((l) => l.name), ['default', 'carnaval', 'halloween', 'natal']);

function colors(look) {
  const value = (name) => parse(look.palette[name] ?? defaults[name]);
  return { text: value('text-color'), background: value('background'), backdrop: value('backdrop'), highlight: value('focus-color') };
}

const ratio = (a, b) => contrastRatio(a, b);

for (const look of looks) {
  const c = colors(look);
  const board = over(c.background, W);
  const veil = over(c.backdrop, board);

  test(`${look.name}: the text on the board is at least ${MIN}:1`, () => {
    const r = ratio(c.text, board);
    assert.ok(r >= MIN, `${r.toFixed(2)}:1`);
  });

  test(`${look.name}: the text and your own name on the veil (paused, game over) are at least ${MIN}:1`, () => {
    for (const [what, color] of [['text', c.text], ['highlight', c.highlight]]) {
      const r = ratio(color, veil);
      assert.ok(r >= MIN, `${what}: ${r.toFixed(2)}:1`);
    }
  });

  test(`${look.name}: the text of the modal is at least ${MIN}:1 over a white page and over a black one`, () => {
    for (const [page, color] of [['white', W], ['black', B]]) {
      const r = ratio(c.text, over(c.backdrop, color));
      assert.ok(r >= MIN, `${page}: ${r.toFixed(2)}:1`);
    }
  });
}

test('the inline bar does not use the color of the skin: it follows --snake-bar-color, --snake-text-color or the page', () => {
  const def = TOKEN_DEFS.find((t) => t.name === 'bar-color');
  assert.ok(def, 'the token exists');
  assert.equal(def.skin, false);
  assert.ok(!themeCSS.includes('--_skin-bar-color'));
  for (const look of looks) assert.ok(!('bar-color' in look.palette), `${look.name} does not set bar-color`);
  assert.ok(themeCSS.includes('div.frame .bar { color: var(--_bar-color); }'));
  assert.ok(themeCSS.includes('dialog.frame, .board { color: var(--_text-color); }'));
  const frame = /\n\.frame \{([^}]*)\}/.exec(themeCSS);
  assert.ok(frame, 'the .frame rule exists');
  assert.ok(!/(^|[;\s])color:/.test(frame[1]), '.frame has no color');
  const button = /\n\.btn \{([^}]*)\}/.exec(themeCSS)[1];
  assert.ok(button.includes('border: 1px solid currentColor;'));
});

test('the inline bar buttons keep their contrast when hovered and focused: no skin background, a focus ring in the bar color', () => {
  assert.ok(themeCSS.includes('div.frame .bar .btn:hover { background: transparent; box-shadow: inset 0 0 0 1px currentColor; }'));
  assert.ok(themeCSS.includes('div.frame .bar :focus-visible { outline-color: var(--snake-focus-color, currentColor); }'));
});

test('the case that was wrong: the Halloween text over a white page has no contrast', () => {
  const halloween = colors(looks.find((l) => l.name === 'halloween'));
  assert.ok(ratio(halloween.text, W) < MIN);
});
