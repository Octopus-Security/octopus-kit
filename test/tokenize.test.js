'use strict';
// bin/octopus-tokenize.mjs: colour literals onto kit tokens, by property, nearest dark value, never grey<->colour.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const load = () => import(path.join(__dirname, '..', 'bin', 'octopus-tokenize.mjs'));

test('parses hex and rgb forms', async () => {
  const { parseColour } = await load();
  assert.deepStrictEqual(parseColour('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepStrictEqual(parseColour('#00000080').a.toFixed(2), '0.50');
  assert.deepStrictEqual(parseColour('rgba(255, 77, 77, 0.3)'), { r: 255, g: 77, b: 77, a: 0.3 });
  assert.strictEqual(parseColour('rgb(1 2 3 / 50%)').a, 0.5);
  assert.strictEqual(parseColour('red'), null);
});

test('picks a token by property: text, surface, border', async () => {
  const { tokenize } = await load();
  const r = tokenize('.a{color:#e6e9ef;background:#161a21;border:1px solid #2a2f3a}');
  assert.strictEqual(r.css, '.a{color:var(--o-text);background:var(--o-surface);border:1px solid var(--o-border)}');
});

test('an alpha becomes a color-mix tint, and a dark warm box a tint of the status colour', async () => {
  const { tokenize } = await load();
  const r = tokenize('.w{background:rgba(255,77,77,.1);color:#ff9ba0}.x{background:#2a2418}');
  assert.match(r.css, /background:color-mix\(in srgb, var\(--o-danger\) 10%, transparent\)/);
  assert.match(r.css, /color:var\(--o-danger\)/, 'a pale red text is still the danger colour');
  assert.match(r.css, /\.x\{background:color-mix\(in srgb, var\(--o-warn\) \d+%, var\(--o-surface\)\)\}/);
});

test('a cool grey stays a grey, never the accent or info', async () => {
  const { tokenize } = await load();
  const r = tokenize('.g{background:#1b2230;color:#9aa4b5}', { app: 'ee' });
  assert.strictEqual(r.css, '.g{background:var(--o-surface-2);color:var(--o-muted)}');
});

test('the app accent counts as --o-accent', async () => {
  const { tokenize, darkPalette } = await load();
  const acc = require('../tokens/accents.json').shopper.dark.accent;
  assert.ok(darkPalette('shopper').accent);
  assert.strictEqual(tokenize(`.b{background:${acc}}`, { app: 'shopper' }).css, '.b{background:var(--o-accent)}');
});

test('keeps what is a decision: --keep, tokenize-keep, fill/stroke, custom properties, far colours', async () => {
  const { tokenize } = await load();
  const css = ':root{--x:#123456}.bb-hole{background:#161a21}.p{fill:#161a21}.q{color:#ff00ff}\n.k{color:#e6e9ef} /* tokenize-keep */\n';
  const r = tokenize(css, { keep: '^\\.bb-' });
  assert.strictEqual(r.css, css);
  assert.deepStrictEqual(r.kept.map(k => k.why), ['custom property', 'kept by --keep or tokenize-keep', 'fill/stroke (use --svg)', 'no token near enough', 'kept by --keep or tokenize-keep']);
  assert.match(tokenize('.p{fill:#161a21}', { svg: true }).css, /fill:var\(--o-surface\)/);
});

test('inside @media, and comments are left as they are', async () => {
  const { tokenize } = await load();
  const r = tokenize('/* #fff */\n@media (max-width: 600px){.a{color:#e6e9ef}}');
  assert.strictEqual(r.css, '/* #fff */\n@media (max-width: 600px){.a{color:var(--o-text)}}');
});

test('--map forces a literal to a token, or renames a token everywhere (tints too)', async () => {
  const { tokenize } = await load();
  assert.strictEqual(tokenize('.a{color:#e67e22}', { map: '#e67e22=warn' }).css, '.a{color:var(--o-warn)}');
  const r = tokenize('.b{color:#3ddc97;background:#162d1e}', { map: 'success=accent' });
  assert.match(r.css, /color:var\(--o-accent\)/);
  assert.match(r.css, /background:color-mix\(in srgb, var\(--o-accent\) \d+%, var\(--o-surface\)\)/);
  assert.throws(() => tokenize('.c{}', { map: 'nonsense' }), /bad --map/);
});
