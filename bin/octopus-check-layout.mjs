#!/usr/bin/env node
/**
 * octopus-check-layout — static check of an app's CSS and page templates against docs/layout.md
 * "Layout & text rules", plus the layout bugs that overlap text at 320-420px. No browser, no dependencies.
 *
 *   node bin/octopus-check-layout.mjs <dir...> [--json] [--strict] [--ignore RULE,RULE]
 *
 * Reads *.css, <style> blocks in *.html / *.ejs / *.jsx / *.tsx, and the page heads of those templates.
 * Skips node_modules, .git, dist, build, .next, coverage, test, public/vendor.
 * Exit 0 clean (or warnings only), 1 on any error (any finding with --strict), 2 usage.
 * The runtime half (does anything actually overflow or overlap) is octopus-check-overflow.
 *
 * Severity: ERROR is a rule from layout.md that is unambiguous. WARN is a pattern that CAN break at 320px and
 * needs a human look; a deliberate use is silenced with a CSS comment containing `layout-ok: RULE` on that line or the line above.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage', 'test', 'tests', '__tests__', 'vendor', '.output']);
const CSS_EXT = new Set(['.css']);
const TPL_EXT = new Set(['.html', '.ejs', '.jsx', '.tsx', '.vue', '.svelte', '.astro']);

export const RULES = {
  'viewport-cover': ['error', 'viewport meta must be exactly width=device-width, initial-scale=1, viewport-fit=cover'],
  'viewport-zoom': ['error', 'viewport meta blocks zoom (maximum-scale / user-scalable=no) or fixes a width'],
  'break-all': ['error', 'word-break: break-all splits words mid-letter; use overflow-wrap: anywhere on the one element that needs it'],
  'native-check': ['error', 'a checkbox or radio the browser draws itself: link the kit base.css, or give input[type=checkbox] and input[type=radio] `appearance: none` and your own look'],
  'native-dialog': ['error', 'a browser pop-up (confirm, alert, prompt): a browser told to stop them answers no and shows nothing. Use ui/dialog.js (oDialog)'],
  'bare-link': ['error', 'a link that stands alone and looks like plain text: make it a button (o-btn), a row or a card a finger can hit (docs/layout.md rule 21). Links inside a sentence are fine'],
  'bare-url': ['error', 'a web address shown as the text of a link: say where it goes instead (docs/layout.md rule 21)'],
  'vh-no-dvh': ['warn', '100vh without 100dvh in the same file: the phone URL bar covers the bottom'],
  'neg-margin': ['warn', 'negative margin can pull a block over its neighbour at 320px'],
  'fixed-width': ['warn', 'fixed width/min-width above 300px; use min(Npx, 100%), minmax(0, 1fr) or flex-wrap'],
  'grid-fixed-tracks': ['warn', 'grid-template-columns with fixed tracks summing above 320px and no media query'],
  'grid-auto-track': ['warn', 'a grid with an `auto` track next to a flexible one: the auto track takes its max-content width and can squeeze the other column to 0 (name/detail rows). Place every child in an explicit column, add min-width: 0, or stack on phones'],
  'nowrap-label': ['warn', 'white-space: nowrap on a th/dt label column: in a narrow pane the table gives the labels their full width and squeezes the values to one character a line. Use .o-facts for key/value sheets (rule 16), or let the label wrap'],
  'nowrap': ['warn', 'white-space: nowrap on a text block can force the row wider than the screen; allow it only on short labels'],
  'fixed-height-clip': ['warn', 'a fixed height with overflow hidden on a text box: when the text wraps on a phone the rest is cut off (rule 20). Use min-height, or say it on purpose with text-overflow: ellipsis / line-clamp and a way to read the rest'],
  'input-font': ['warn', 'input/select/textarea font-size under 16px makes iOS Safari zoom on focus'],
  'tw-fixed': ['warn', 'Tailwind arbitrary width above 300px (w-[Npx] / min-w-[Npx])'],
  'p-body-clip': ['warn', 'no `overflow-x: clip` on body anywhere (kit rule 2)'],
  'p-html-bg': ['warn', 'no background on html (rule 1: overscroll paints html)'],
  'p-wrap': ['warn', 'no `overflow-wrap: break-word` / anywhere on body text (rule 4)'],
  'p-code-wrap': ['warn', 'no `overflow-wrap: anywhere` on code/kbd (rule 5)'],
  'p-media-max': ['warn', 'no `max-width: 100%` on img/video/svg (rule 7/13)'],
  'p-dvh': ['warn', 'no `100dvh` anywhere (rule 3)'],
};

function walk(dir, out = []) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name.startsWith('.') && e.name !== '.') { if (e.isDirectory()) continue; }
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, out); }
    else if (e.isFile() && !/\.min\.(css|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;

/** Blank out comments but keep newlines and length, so offsets still map to lines. */
const blank = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

function cssBlocks(text) {
  // Returns [{sel, body, start, inMedia}] for every declaration block (flattened one level of @media).
  const out = []; const t = blank(text);
  const re = /([^{}]+)\{([^{}]*)\}/g; let m;
  while ((m = re.exec(t))) {
    const sel = m[1].trim(); if (!sel || sel.startsWith('@')) continue;
    const before = t.slice(0, m.index);
    const opens = (before.match(/@media[^{]*\{/g) || []).length;
    // crude: inside a media block when more @media-opens than the closes that follow them; good enough for a lint
    let depth = 0; for (const ch of before) { if (ch === '{') depth++; else if (ch === '}') depth--; }
    out.push({ sel, body: m[2], start: m.index + m[1].length - m[1].trimStart().length, inMedia: depth > 0 && opens > 0 });
  }
  return out;
}

export function checkCss(text, file, { findings, summary }) {
  const raw = text;
  const add = (rule, idx, extra = '') => {
    const ln = lineOf(raw, idx);
    const lines = raw.split('\n');
    const near = (lines[ln - 1] || '') + (lines[ln - 2] || '');
    if (new RegExp(`layout-ok:[^*]*\\b${rule}\\b`).test(near)) return;
    findings.push({ file, line: ln, rule, severity: RULES[rule][0], message: RULES[rule][1] + (extra ? ` [${extra}]` : '') });
  };
  const t = blank(raw);
  for (const m of t.matchAll(/word-break\s*:\s*break-all/g)) add('break-all', m.index);
  if (/100vh/.test(t) && !/dvh/.test(t)) add('vh-no-dvh', t.indexOf('100vh'));
  for (const b of cssBlocks(raw)) {
    const off = (s) => b.start + b.body.indexOf(s);
    for (const m of b.body.matchAll(/margin(?:-(?:left|right|top|inline|inline-start|inline-end))?\s*:\s*([^;]+)/g)) {
      if (/(^|\s)-(\d+(?:\.\d+)?)(px|rem|em)/.test(m[1])) {
        const n = parseFloat(m[1].match(/-(\d+(?:\.\d+)?)(px|rem|em)/)[1]); const u = m[1].match(/-(\d+(?:\.\d+)?)(px|rem|em)/)[2];
        if ((u === 'px' ? n : n * 16) >= 8) add('neg-margin', off(m[0]), `${b.sel.split('\n')[0].slice(0, 50)}: ${m[0].trim()}`);
      }
    }
    for (const m of b.body.matchAll(/(?<![\w-])(width|min-width|flex-basis)\s*:\s*(\d+(?:\.\d+)?)px/g)) {
      if (+m[2] > 300 && !/(^|;)\s*max-width\s*:\s*100%/.test(b.body)) {
        if (/@page|\bprint\b/.test(b.sel)) continue;
        add('fixed-width', off(m[0]), `${b.sel.split('\n')[0].slice(0, 50)}: ${m[0].trim()}`);
      }
    }
    const g = b.body.match(/grid-template-columns\s*:\s*([^;]+)/);
    if (g) {
      const v = g[1].trim();
      const tracks = v.replace(/minmax\([^)]*\)|repeat\([^)]*\)/g, (s) => (/auto-(fit|fill)/.test(s) ? 'F' : s));
      if (!b.inMedia && !/minmax|fr|%|auto|F/.test(tracks)) {
        const sum = [...v.matchAll(/(\d+(?:\.\d+)?)px/g)].reduce((a, x) => a + +x[1], 0);
        if (sum > 320) add('grid-fixed-tracks', off(g[0]), `${b.sel.split('\n')[0].slice(0, 50)}: ${v}`);
      }
      if (/(^|\s)auto(\s|$)/.test(v.replace(/minmax\([^)]*\)/g, 'M')) && /fr|minmax/.test(v) && !/repeat\(/.test(v))
        add('grid-auto-track', off(g[0]), `${b.sel.split('\n')[0].slice(0, 50)}: ${v}`);
    }
    if (/white-space\s*:\s*nowrap/.test(b.body) && /(^|[\s,>])(th|dt)\s*($|[,:.\s{>])/i.test(b.sel) && !/text-overflow\s*:\s*ellipsis/.test(b.body))
      add('nowrap-label', off('white-space'), b.sel.split('\n')[0].slice(0, 60));
    if (/white-space\s*:\s*nowrap/.test(b.body) && /(^|[\s,>])(p|li|td|dd|span|a|label|h[1-6]|\.[\w-]*(name|title|desc|text|meta|detail|label|msg)[\w-]*)\s*($|[,:.\s{>])/i.test(b.sel) && !/text-overflow\s*:\s*ellipsis/.test(b.body))
      add('nowrap', off('white-space'), b.sel.split('\n')[0].slice(0, 60));
    {
      const h = b.body.match(/(?<![\w-])height\s*:\s*(\d+(?:\.\d+)?)(px|rem|em)\b/);
      // under 4px is the visually-hidden pattern (screen-reader text), not a box meant to show text
      if (h && (h[2] === 'px' ? +h[1] : +h[1] * 16) >= 4 && /(?<![\w-])overflow(?:-y)?\s*:\s*(hidden|clip)/.test(b.body) && !/text-overflow\s*:\s*ellipsis|line-clamp/.test(b.body) &&
          /(^|[\s,>])(p|li|td|dd|span|a|label|button|h[1-6]|\.[\w-]*(name|title|desc|text|meta|detail|label|msg|btn|button|chip|badge|tab|pill|caption)[\w-]*)\s*($|[,:.\s{>])/i.test(b.sel) &&
          !/icon|avatar|thumb|img|logo|swatch|dot|bar|track|spinner/i.test(b.sel))
        add('fixed-height-clip', off(h[0]), `${b.sel.split('\n')[0].slice(0, 50)}: ${h[0].trim()}`);
    }
    if (/(^|[\s,>])(input|select|textarea)\b/.test(b.sel.replace(/:not\([^)]*\)/g, '')) && !/type=["']?(checkbox|radio|range|color|file)/.test(b.sel.replace(/:not\([^)]*\)/g, ''))) {
      const f = b.body.match(/(?<![\w-])font-size\s*:\s*(\d+(?:\.\d+)?)(px|rem|em)/);
      const px = f && (f[2] === 'px' ? +f[1] : +f[1] * 16);
      if (f && px >= 16 && (b.inMedia || /!important/.test(b.body))) summary.input16 = true;
      if (f && px < 16) add('input-font', off(f[0]), `${b.sel.split('\n')[0].slice(0, 50)}: ${f[0]}`);
    }
    // Boxes: does this sheet draw them itself, or hand them back to the browser?
    if (/\[type=["']?(checkbox|radio)/.test(b.sel.replace(/:not\([^)]*\)/g, ''))) {
      const ap = b.body.match(/(?<![\w-])appearance\s*:\s*([\w-]+)/);
      if (ap && ap[1] === 'none') for (const k of ['checkbox', 'radio']) if (new RegExp(`type=["']?${k}`).test(b.sel)) (summary.drawn ||= {})[k] = true;
      if (ap && ap[1] !== 'none' && !b.inMedia) add('native-check', off(ap[0]), b.sel.split('\n')[0].slice(0, 60));
    }
    // project-level signals
    const s = b.sel.replace(/\s+/g, ' ');
    // hidden is stricter than clip (a full-screen app that never scrolls the page, e.g. a DAW): both keep the page from scrolling sideways.
    if (/(^|,\s*)body(\s*,|$)/.test(s) && /overflow(-x)?\s*:\s*(clip|hidden)\b/.test(b.body)) summary.bodyClip = true;
    if (/(^|,\s*)html(\s*,|$)/.test(s) && /background(-color)?\s*:/.test(b.body)) summary.htmlBg = true;
    if (/(^|,\s*)(html|body|:root)(\s*,|$)/.test(s) && /overflow-wrap\s*:\s*(break-word|anywhere)/.test(b.body)) summary.wrap = true;
    if (/\b(code|kbd)\b/.test(s) && /overflow-wrap\s*:\s*anywhere/.test(b.body)) summary.codeWrap = true;
    if (/\b(img|video|svg)\b/.test(s) && /max-width\s*:\s*100%/.test(b.body)) summary.mediaMax = true;
  }
  if (/100dvh/.test(t)) summary.dvh = true;
}

/** First visible checkbox and radio in a source file: { checkbox: line, radio: line }. A box hidden by class or attribute is a mechanism, not a control. */
function boxesIn(text) {
  const out = {};
  for (const m of text.matchAll(/<input\b(?:[^>"'`]|"[^"]*"|'[^']*'|`[^`]*`)*>/g)) {
    const t = m[0].match(/\btype=\\?["'](checkbox|radio)\\?["']/);
    if (!t || out[t[1]] || /\bhidden\b|o-shell__toggle|sr-only|layout-ok: native-check/.test(m[0])) continue;
    out[t[1]] = lineOf(text, m.index);
  }
  return out;
}

/**
 * Lines that open the browser's own pop-up. With `window.` always; a bare confirm('…') only when it is handed text and
 * the file does not define or import that name itself. Comments do not count.
 */
export function popupsIn(text) {
  const out = [];
  const t = blank(text).replace(/(^|[\s;{}(,])\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' ')).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  const lines = text.split('\n');
  for (const m of t.matchAll(/(?<![\w$.])(window\s*\??\.\s*)?(confirm|alert|prompt)\s*\(\s*(['"`])?/g)) {
    const [, win, name, quote] = m;
    if (!win && (!quote || new RegExp(`(function|const|let|var)\\s+${name}\\b|import\\s*\\{[^}]*\\b${name}\\b`).test(t))) continue;
    const line = lineOf(text, m.index);
    if (/layout-ok:[^\n]*\bnative-dialog\b/.test((lines[line - 1] || '') + (lines[line - 2] || ''))) continue;
    out.push({ line, name });
  }
  return out;
}
const BLOCK = /^(p|li|ul|ol|div|td|th|tr|dd|dt|dl|section|article|nav|footer|header|main|aside|form|details|summary|body|br|hr|h[1-6]|figure|figcaption|fieldset|table|tbody|menu|dialog|blockquote|label)$/i;
const BOXY = /(?<![\w-])(min-height|padding(?:-(?:block|top|bottom|inline))?|background(?:-color)?|border(?:-(?:top|bottom))?|height)\s*:\s*(?!0(?:px)?\s*(?:;|$)|none|transparent|inherit)/;
const TW_BOX = /(^|\s|:)(p|px|py|pt|pb)-[\d.[]+|(^|\s|:)(min-h|h|bg|border|rounded)(-|\s|$)|(^|\s)(btn|button|card|chip|pill|tab|tile)\b/;
const last = (sel) => sel.trim().split(/[\s>+~]+/).pop() || '';
/** From an app's sheets: which classes make a box you can press, and which wrappers do it for the links inside them. */
export function linkStyles(css) {
  const boxed = new Set(), known = new Set(), wrap = new Set(), tags = new Set(); let all = false;
  for (const b of cssBlocks(css)) for (const sel of b.sel.split(',')) {
    const end = last(sel), box = BOXY.test(b.body), cls = [...end.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    for (const c of cls) { known.add(c); if (box && !/:(hover|focus|active)/.test(end)) boxed.add(c); }
    if (!box || !/^a(?![\w-])/.test(end) || /:(hover|focus|active|visited)/.test(end)) continue;
    const up = sel.trim().slice(0, sel.trim().length - end.length);
    // Only the nearest wrapper counts: `.page td > a` is about table cells, not about the whole page.
    const near = last(up.replace(/[\s>+~]+$/, '')), nearCls = [...near.matchAll(/\.([\w-]+)/g)].map((m) => m[1]), tag = near.match(/^[a-z][a-z0-9]*/)?.[0];
    if (nearCls.length) wrap.add(nearCls.at(-1)); else if (tag) tags.add(tag); else if (end === 'a') all = true;
  }
  return { boxed, known, wrap, tags, all };
}
/** Same length as the source, with template code blanked: what prints text becomes letters, what only decides becomes spaces. */
function asMarkup(text) {
  const keep = (m, ch) => m.replace(/[^\n]/g, ch);
  let t = text.replace(/<!--[\s\S]*?-->/g, (m) => keep(m, ' ')).replace(/\{\/\*[\s\S]*?\*\/\}/g, (m) => keep(m, ' '))
    .replace(/<%([=-]?)[\s\S]*?%>/g, (m, out) => (out && !/<%-\s*(include|await include)/.test(m) ? keep(m, 'x') : keep(m, ' ')));
  return t.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => keep(m, ' '));
}
const TAG = /<(\/?)([A-Za-z][\w.-]*)((?:[^>"'`{]|"[^"]*"|'[^']*'|`[^`]*`|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*)>/g;
/**
 * Links that stand alone and look like plain text, and web addresses used as a link's words. A guess from the source, so it
 * leaves out what it cannot tell: a link with a class it has no sheet for, one built in script, and one inside a sentence.
 */
export function bareLinksIn(text, styles, { jsx = false } = {}) {
  const out = [], t = asMarkup(text), rows = text.split('\n'), toks = [...t.matchAll(TAG)].map((m) => ({ at: m.index, end: m.index + m[0].length, close: !!m[1], name: m[2], attrs: m[3], self: /\/$/.test(m[3]) }));
  const isA = (k) => /^(a|Link|NavLink)$/.test(k.name);
  // Words between two places: JSX code between tags is not words, but {value} is.
  const words = (a, b) => { let s = t.slice(a, b); if (jsx) s = s.replace(/[{(]?[^{}<>]*(&&|\?|=>|\|\|)\s*\(?\s*$/, ' ').replace(/^\s*\)?\s*(:\s*(null|''|""|undefined|false|\(?))?\s*\)*\}?/, ' '); return s.replace(/&(nbsp|middot|bull|rsaquo|raquo|rarr|larr);|[\s·|•›»→←,/()\-–—{}:;]+/g, ''); };
  const stack = [];
  for (let i = 0; i < toks.length; i++) {
    const k = toks[i];
    if (!isA(k)) {
      if (k.self || /^(br|hr|img|input|meta|link|source|wbr|path|circle|rect|line)$/i.test(k.name)) continue;
      if (!k.close) stack.push(k); else { const j = stack.map((s) => s.name).lastIndexOf(k.name); if (j >= 0) stack.length = j; }
      continue;
    }
    if (k.close || k.self) continue;
    let e = i + 1; while (e < toks.length && !(isA(toks[e]) && toks[e].close)) e++;
    if (e >= toks.length) break;
    const raw = text.slice(k.at, k.end), inner = text.slice(k.end, toks[e].at).trim(), line = lineOf(text, k.at);
    const quiet = (rule) => new RegExp(`layout-ok:[^\\n]*\\b${rule}\\b`).test((rows[line - 1] || '') + (rows[line - 2] || ''));
    const href = (raw.match(/\b(?:href|to)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{[^}]*\}))/) || []).slice(1).find((x) => x != null) || '';
    const plain = inner.replace(/<\/?(code|small|span|strong)\b[^>]*>/g, '').trim();
    if ((/^https?:\/\/\S+$/.test(plain) || (/^(<%[=-]\s*[\w.$[\]]*(url|href|link)\s*%>|\{[\w.$[\]?]*(url|href|link)\})$/i.test(plain) && plain.replace(/<%-/, '<%=') === href)) && !quiet('bare-url')) out.push({ rule: 'bare-url', line, text: plain.slice(0, 50) });
    const kids = toks.slice(i + 1, e), skip = e; i = e;
    if (kids.some((x) => /^(img|svg|picture|div|h[1-6]|p|section|article|figure|canvas)$/i.test(x.name) || /^[A-Z]/.test(x.name))) continue;
    if (/\bstyle\s*=[^>]*(padding|min-?height|background|border)/i.test(raw) || /skip|sr-only/.test(raw)) continue;
    const cm = raw.match(/\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/), cls = cm ? cm[1] ?? cm[2] ?? cm[3] : '';
    if (cm) {
      const names = cm[3] ? [...cls.matchAll(/\.([\w-]+)|["'`]([^"'`]+)["'`]/g)].flatMap((m) => (m[1] ? [m[1]] : m[2].split(/\s+/))) : cls.split(/\s+/).filter(Boolean);
      if (!names.length || names.some((n) => /^o-(btn|card|nav|tab|tile|shell|chip|fab)/.test(n) || /brand|logo/i.test(n)) || TW_BOX.test(cls) || names.some((n) => styles.boxed.has(n)) || !names.every((n) => styles.known.has(n))) continue;
    }
    if (stack.some((s) => /^h[1-6]$/i.test(s.name))) continue;      // the title of a card
    if (styles.all || stack.some((s) => styles.tags.has(s.name) || [...s.attrs.matchAll(/[\w-]+/g)].some((m) => styles.wrap.has(m[0]) || /crumb/i.test(m[0])))) continue;
    // Walk out both ways, over inline tags and other links, to the edge of the block. Any words on the way: it is in a sentence.
    let alone = true;
    for (let j = i0(toks, k) - 1, to = k.at; ; j--) {
      const p = toks[j];
      if (words(p ? p.end : 0, to)) { alone = false; break; }
      if (!p || BLOCK.test(p.name) || (/^[A-Z]/.test(p.name) && !isA(p))) break;
      if (isA(p) && p.close) { while (j > 0 && !(isA(toks[j]) && !toks[j].close)) j--; to = toks[j].at; continue; }
      to = p.at;
    }
    for (let j = skip + 1, from = toks[skip].end; alone; j++) {
      const p = toks[j];
      if (words(from, p ? p.at : t.length)) { alone = false; break; }
      if (!p || BLOCK.test(p.name) || (/^[A-Z]/.test(p.name) && !isA(p))) break;
      if (isA(p) && !p.close) { while (j < toks.length - 1 && !(isA(toks[j]) && toks[j].close)) j++; from = toks[j].end; continue; }
      from = p.end;
    }
    if (alone && !quiet('bare-link')) out.push({ rule: 'bare-link', line, text: inner.replace(/\s+/g, ' ').slice(0, 50) });
  }
  return out;
}
const i0 = (toks, k) => toks.indexOf(k);

/** Code a browser runs: a page, or a script in a folder that is sent to one. A bot's own alert() on the server is not a pop-up. */
const inBrowser = (rel) => TPL_EXT.has(path.extname(rel)) || (/\.(js|mjs|ts)$/.test(rel) && !/\.d\.ts$/.test(rel) && /(^|\/)(public|static|client|frontend|assets|ui)\//.test(rel));

export function checkTemplate(text, file, { findings, summary = {} }) {
  const add = (rule, idx, extra = '') => findings.push({ file, line: lineOf(text, idx), rule, severity: RULES[rule][0], message: RULES[rule][1] + (extra ? ` [${extra}]` : '') });
  for (const m of text.matchAll(/<meta\b[^>]*name\s*=\s*["']viewport["'][^>]*>/gi)) {
    const tag = m[0];
    if (new RegExp('layout-ok:[^>]*\\b(viewport-cover|viewport-zoom)\\b').test(text.slice(Math.max(0, m.index - 200), m.index))) continue;
    const c = (tag.match(/content\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    const norm = c.split(',').map((x) => x.trim().replace(/\s*=\s*/, '=').replace(/^initial-scale=1\.0+$/, 'initial-scale=1')).filter((x) => Boolean(x) && !x.startsWith('interactive-widget=')).sort().join(',');
    if (/maximum-scale|user-scalable\s*=\s*(no|0)/i.test(c) || /width\s*=\s*\d+/.test(c)) add('viewport-zoom', m.index, c);
    else if (norm !== 'initial-scale=1,viewport-fit=cover,width=device-width') add('viewport-cover', m.index, c);
  }
  for (const m of text.matchAll(/(?<![\w-])(?:min-)?w-\[(\d+)px\]/g)) if (+m[1] > 300) add('tw-fixed', m.index, m[0]);
  for (const sm of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const pad = text.slice(0, sm.index + sm[0].indexOf(sm[1])).replace(/[^\n]/g, '');
    const sub = pad + sm[1];
    checkCss(sub, file, { findings, summary });
  }
}

export function checkDir(dir) {
  const findings = []; const summary = {}; const stats = { css: 0, templates: 0, viewportPages: 0 };
  for (const f of walk(dir)) {
    const ext = path.extname(f); const rel = path.relative(dir, f);
    if (CSS_EXT.has(ext)) { let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; } stats.css++; checkCss(t, rel, { findings, summary }); }
    else if (TPL_EXT.has(ext)) {
      let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
      stats.templates++; if (/name\s*=\s*["']viewport["']/i.test(t)) stats.viewportPages++;
      checkTemplate(t, rel, { findings, summary });
      for (const sm of t.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) checkCss(sm[1], rel, { findings: [], summary }); // signals only
    }
  }
  for (const f of walk(dir)) {
    const rel = path.relative(dir, f);
    if (!inBrowser(rel.split(path.sep).join('/'))) continue;
    let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (t.length > 2e6) continue;
    for (const p of popupsIn(t)) findings.push({ file: rel, line: p.line, rule: 'native-dialog', severity: 'error', message: RULES['native-dialog'][1] + ` [${p.name}]` });
  }
  let sheets = ''; const pages = [];
  for (const f of walk(dir)) {
    const ext = path.extname(f); if (!CSS_EXT.has(ext) && !TPL_EXT.has(ext)) continue;
    let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (CSS_EXT.has(ext)) sheets += `\n${t}`; else { pages.push([f, t]); for (const m of t.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) sheets += `\n${m[1]}`; }
  }
  const styles = linkStyles(sheets);
  for (const [f, t] of pages) if (!/(^|\/)(e?mails?|pdf)\//i.test(path.relative(dir, f))) for (const b of bareLinksIn(t, styles, { jsx: /\.[jt]sx$/.test(f) })) findings.push({ file: path.relative(dir, f), line: b.line, rule: b.rule, severity: 'error', message: `${RULES[b.rule][1]} [${b.text}]` });
  // Project-level: only meaningful when the app has CSS at all, and not satisfied by linking the kit's base.css.
  // Only a page that LINKS base.css gets its rules. Depending on the package is not enough: most apps pin the kit
  // for its server helpers and never load base.css, and the old package.json shortcut skipped them unchecked
  // (2026-12-14: kitchen was missing rules 5 and 7 behind it).
  // Apps link it as kit('/ui/base.css'), import 'octopus-kit/ui/base.css', or a '/kit/ui/base.css' route in server code:
  // the kit's own path, ui/base.css (or the /v0/ CDN copy), in a template or a source file.
  const SRC_EXT = new Set([...TPL_EXT, '.js', '.mjs', '.cjs', '.ts']);
  const kit = (() => { try { return walk(dir).some((f) => SRC_EXT.has(path.extname(f)) && /(\bui\/base\.css|\/v0\/base\.css)/.test(fs.readFileSync(f, 'utf8'))); } catch { return false; } })();
  summary.kit = kit;
  if (!kit) {
    const missing = ['checkbox', 'radio'].filter((k) => !(summary.drawn || {})[k]);
    for (const f of missing.length ? walk(dir) : []) {
      if (!SRC_EXT.has(path.extname(f))) continue;
      let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
      if (t.length > 2e6) continue;
      const found = boxesIn(t);
      for (const k of missing) if (found[k]) findings.push({ file: path.relative(dir, f), line: found[k], rule: 'native-check', severity: 'error', message: RULES['native-check'][1] + ` [${k}]` });
    }
  }
  // A phone-only (or !important) 16px rule for inputs overrides the smaller sizes the same sheets set elsewhere.
  if (summary.input16) for (let i = findings.length - 1; i >= 0; i--) if (findings[i].rule === 'input-font') findings.splice(i, 1);
  if (stats.css + stats.templates > 0 && !kit) {
    const P = (rule, ok) => { if (!ok) findings.push({ file: '(project)', line: 0, rule, severity: RULES[rule][0], message: RULES[rule][1] }); };
    P('p-body-clip', summary.bodyClip); P('p-html-bg', summary.htmlBg); P('p-wrap', summary.wrap);
    P('p-code-wrap', summary.codeWrap); P('p-media-max', summary.mediaMax); P('p-dvh', summary.dvh);
  }
  return { dir, stats, summary, findings };
}

export async function main(argv = process.argv.slice(2)) {
  const dirs = []; let json = false; let strict = false; let ignore = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true; else if (a === '--strict') strict = true;
    else if (a === '--ignore') ignore = new Set(String(argv[++i]).split(','));
    else if (a === '-h' || a === '--help') { dirs.length = 0; break; } else dirs.push(a);
  }
  if (!dirs.length) { console.error('usage: octopus-check-layout <dir...> [--json] [--strict] [--ignore RULE,RULE]'); return 2; }
  const results = dirs.map((d) => { const r = checkDir(path.resolve(d)); r.findings = r.findings.filter((f) => !ignore.has(f.rule)); return r; });
  let bad = false;
  if (json) console.log(JSON.stringify(results, null, 2));
  for (const r of results) {
    const errs = r.findings.filter((f) => f.severity === 'error'); const warns = r.findings.filter((f) => f.severity !== 'error');
    if (errs.length || (strict && warns.length)) bad = true;
    if (json) continue;
    console.log(`${errs.length || (strict && warns.length) ? 'FAIL' : 'OK  '} ${r.dir}  (${r.stats.css} css, ${r.stats.templates} templates; ${errs.length} errors, ${warns.length} warnings)`);
    for (const f of r.findings.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1))) console.log(`  ${f.severity.toUpperCase().padEnd(5)} ${f.file}${f.line ? ':' + f.line : ''}  ${f.rule}: ${f.message}`);
  }
  return bad ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then((c) => { process.exitCode = c; });
}
