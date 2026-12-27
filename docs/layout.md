# Layout

`ui/layout.css` (live at `/v0/layout.css`, pinned at `/kit/ui/layout.css`) is the responsive layer:
mobile-first, plain CSS, tokens only. It is optional and goes after `components.css`.
`blocks/o-shell.js` is an optional enhancement for the drawer. `docs/preview.html` shows every piece;
**view it at 390, 768 and 1280 px wide**.

## Breakpoints

Always `min-width`, always one of these four. A custom property cannot be used in a media query, so the
values are constants, mirrored as tokens (`--o-bp-sm|md|lg|xl` in `tokens.css`, for scripts) and as
`@custom-media` comments at the top of `layout.css`. A test keeps every copy equal.

| Name | px | Means | In this layer |
|---|---|---|---|
| `sm` | 480 | large phone | `.o-table--cards` becomes a table; toasts stop spanning the width |
| `md` | 768 | tablet; the phone/desktop switch | the shell drawer becomes a sidebar; the sheet becomes a dialog |
| `lg` | 1024 | desktop | (free for apps) |
| `xl` | 1280 | wide | (free for apps) |

```css
@media (min-width: 768px) { /* md and up */ }
/* with postcss-custom-media:  @custom-media --o-md (min-width: 768px);  @media (--o-md) { } */
```

Replace an app's private values with the nearest one: 340-560 -> sm, 600-860 -> md, 900-1100 -> lg,
1200 and up -> xl. **Tailwind**: `tokens/tailwind-preset.cjs` sets `screens` to these (it moves `sm` from 640
to 480; `2xl` stays 1536). Without the preset:

```js
theme: { extend: { screens: { sm: '480px', md: '768px', lg: '1024px', xl: '1280px' } } }
```

Also: `(hover: hover)` for hover-only styling, `(pointer: coarse)` for finger-sized targets.

## Page head

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
```

`viewport-fit=cover` is what makes `env(safe-area-inset-*)` non-zero on a notched phone; without it every
inset in this layer is simply 0. Link `layout.css` after `components.css` (see `docs/delivery.md`).

## `.o-shell`: header, nav, main

Below md the nav is an off-canvas drawer opened by a hidden checkbox, so it works **with no JavaScript**.
From md it is a sidebar (`.o-shell--top` makes it a top bar instead).

```html
<div class="o-shell">
  <input type="checkbox" id="nav-toggle" class="o-shell__toggle" aria-label="Menu" autocomplete="off">
  <header class="o-shell__header">
    <label class="o-shell__menu-btn" for="nav-toggle">
      <span class="o-shell__menu-icon" aria-hidden="true"></span><span class="o-sr-only">Menu</span>
    </label>
    <a class="o-shell__brand" href="/">Octopus</a>
    <span class="o-shell__spacer"></span>
    <button class="o-btn o-btn--sm">Account</button>
  </header>
  <nav class="o-shell__nav" aria-label="Main">
    <div class="o-shell__nav-head"><strong>Menu</strong>
      <label class="o-shell__close" for="nav-toggle"><span class="o-sr-only">Close menu</span></label></div>
    <a class="o-nav__link is-active" href="/" aria-current="page">Home</a>
    <a class="o-nav__link" href="/things">Things</a>
  </nav>
  <label class="o-shell__scrim" for="nav-toggle"></label>
  <main class="o-shell__main" id="main"><div class="o-page"> ... </div></main>
</div>
```

- The checkbox must be the first child, before header, nav and scrim (the CSS uses `~`). Keep
  `autocomplete="off"` so a reload does not restore it checked.
- The shell is `100vh` with a `100dvh` override, and header, drawer and sidebar pad themselves with the
  safe-area insets. `.o-nav` and `.o-nav__link` work inside the nav (they stack) and inside the header (a row).
- `.o-shell--contained` draws the shell inside a sized box instead of the viewport (previews, iframes).
- `.o-shell--top`: top bar from md.

**Optional JS** (`blocks/o-shell.js`, a module, see `docs/delivery.md`) adds: Escape closes the drawer, focus
moves into it and back to the toggle, Tab stays inside it while open, following a link closes it, and it closes
when the window grows past md. It adds no markup. Without it everything above still works except those five.
Single-page apps that add the shell later call `import { enhance } from '.../blocks/o-shell.js'; enhance(el)`.

## `.o-page`: the content container

```html
<div class="o-page"> ... </div>
```

`max-width: var(--o-page-max)` (72rem), centred, fluid side gutters (`clamp`, never under the safe-area inset),
`min-width: 0` (so it can shrink inside a flex or grid parent), `overflow-wrap: anywhere` (long URLs wrap), `pre`
scrolls sideways, and `img, video, svg` get `max-width: 100%` (`height: auto` for img and video).

A canvas or drawing library that sizes its own SVG needs the opt-out, or the library's drawing is squeezed
(tldraw does): `<div class="o-nofit"> ...editor... </div>`. Tables keep whole words, so a wide one scrolls
(below) rather than squeezing letter by letter.

## `.o-stack`, `.o-cluster`, `.o-grid`

```html
<div class="o-stack"> <p>..</p> <p>..</p> </div>              <!-- vertical rhythm; also .o-stack--sm, .o-stack--lg -->
<div class="o-cluster o-cluster--between"> <span>..</span> <button class="o-btn">..</button> </div>
                                                              <!-- wrapping row; also --end -->
<div class="o-grid"> <div class="o-card">..</div> <div class="o-card">..</div> </div>
                                                              <!-- auto-fit, min 16rem; also .o-grid--sm (11rem), --lg (24rem) -->
```

Children get `min-width: 0`. The grid minimum is `min(16rem, 100%)`, so it never overflows a 320px screen.

## Tables

```html
<!-- scroll sideways with an edge shadow wherever more is hidden -->
<div class="o-table-wrap" tabindex="0" role="region" aria-label="Orders">
  <table class="o-table"> ... </table>
</div>

<!-- cards below sm: a data-label on every cell, from the header text -->
<table class="o-table o-table--cards">
  <thead><tr><th>Name</th><th>Status</th></tr></thead>
  <tbody><tr><td data-label="Name">Alpha</td><td data-label="Status">ok</td></tr></tbody>
</table>
```

Use the wrapper when the columns matter side by side, the cards when each row is a record. Do not combine them.
The header row is hidden visually below sm but stays for screen readers.

## `.o-modal`: sheet below md, dialog from md

```html
<dialog class="o-modal" id="confirm" aria-labelledby="confirm-t">
  <h3 class="o-modal__title" id="confirm-t">Delete it?</h3>
  <p>...</p>
  <div class="o-modal__actions">
    <button class="o-btn o-btn--ghost" onclick="this.closest('dialog').close()">Cancel</button>
    <button class="o-btn o-btn--danger">Delete</button>
  </div>
</dialog>
<script>document.getElementById('confirm').showModal()</script>
```

`showModal()` gives the backdrop, focus trap, Escape and inert page for free. The box has a `max-height`
(`100dvh` minus gutters) and scrolls inside; below md it is a bottom sheet with the home-bar inset.
`.o-modal--wide` for 48rem. The older `.o-modal-scrim > .o-modal` wrapper form gets the same treatment.

## Fixed bars and toasts

```html
<div class="o-fixed-bar"> <span>3 unsaved changes</span> <button class="o-btn o-btn--primary">Save</button> </div>
<div class="o-fixed-bar o-fixed-bar--top"> ... </div>
<div class="o-toast-region"> <div class="o-toast o-toast--success" role="status">Saved.</div> </div>
```

Both clear the notch and home indicator. Give the page bottom padding the height of a bar so it never hides the
last row. A bar is z-index 900, the drawer 1150-1200, modals and toasts above the bar.

## `.o-screen`

`.o-screen { min-height: 100vh; min-height: 100dvh }`: a full-height box that does not jump when the mobile
URL bar moves. `.o-screen--fixed` fixes the height instead (app-like views that scroll internally).

## Form controls and touch (components.css)

- `.o-input`, `.o-select`, `.o-textarea`: `font-size: max(16px, 1rem)` so iOS does not zoom on focus; 44px tall (`--o-tap`).
- `.o-btn` and `.o-nav__link`, `.o-tab`: 44px tall. `.o-btn--sm` and `.o-btn--icon` stay small for a mouse and become 44px under `(pointer: coarse)`.
- `.o-check`: a label wrapping a checkbox or radio with a full-size hit area. `base.css` draws every checkbox and radio in the theme's colours; the browser's own box is never used (owner's rule, 2026-12-26).
- **Switch:** `<label class="o-check"><input type="checkbox" role="switch"> Live</label>`. Use it when the change happens at once; use a checkbox when a Save button follows.
- `octopus-check-layout` fails an app that shows a browser-drawn box (rule `native-check`). An app that does not link `base.css` draws its own with `appearance: none`.
- It also fails an app that opens a browser pop-up (rule `native-dialog`): `confirm()`, `alert()` or `prompt()` in a page or in a script under `public/`, `client/`, `frontend/`, `static/`, `assets/` or `ui/`. Use `oDialog` (docs/dialog.md). On purpose: a comment with `layout-ok: native-dialog` on that line or the one above.
- Hover styling is inside `@media (hover: hover)`, so a tap never leaves a stuck hover state.
- `:focus-visible` rings on every control.

## What an app must do beyond adding classes

1. `viewport-fit=cover` in the viewport meta (safe-area insets are 0 without it).
2. Link `layout.css` (and optionally `o-shell.js`).
3. Delete its own `100vh`, private breakpoints, per-page modal and `.rest-banner`-style fixed-bar CSS as it moves to the kit classes.
4. Nothing in layout.css fires on its own: unclassed markup is unchanged. The one global change is components.css:
   controls are now 44px tall and inputs 16px, which can alter dense screens; use `.o-btn--sm` where a compact one is intended.

## Layout & text rules

The source of truth for every app in the estate. A rule changes here first; apps adopt it by bumping the kit tag. `ui/base.css` applies all of these to any app that links it, and `test/ui.test.js` fails if one is removed.

1. **`html` and `body` both take `var(--o-bg)`.** Overscroll and rubber-band paint `html`; a body-only background shows as a grey bar at the bottom of a phone.
2. **`body { overflow-x: clip }`.** A stray wide element must not make the page scroll sideways. Fix the element too; this is the safety net.
3. **`min-height: 100vh; min-height: 100dvh`** on body (the second line wins where supported). Never a bare `100vh` for a full-height view; `.o-screen` does this.
4. **Words stay whole.** Body text is `overflow-wrap: break-word; hyphens: manual`. Never `word-break: break-all`.
5. **Inline `code`/`kbd` use `overflow-wrap: anywhere`** so a long token (an email, a URL) wraps instead of overflowing, with `box-decoration-break: clone` so the pill's border and padding repeat on each line. Prose around it is not broken.
6. **Wide things scroll inside themselves.** `pre` scrolls (`overflow-x: auto`); tables go in `.o-table-wrap`. The page never scrolls sideways.
7. **`img`, `video`, `svg` are `max-width: 100%`** (`height: auto` for img and video).
8. **16px side gutter** (`--o-space-4`) from `.o-container` / `.o-page`; do not go below it on a phone.
9. **44px minimum tap targets** (`--o-tap`) on buttons, nav links, tabs, checks; inputs are 16px font so iOS does not zoom.
10. **A viewport meta with exactly `width=device-width, initial-scale=1, viewport-fit=cover`** on every page. Never `maximum-scale`/`user-scalable=no` (blocks zoom, an accessibility failure) and never a fixed `width=1024` style value (the page starts zoomed out or offset).
11. **Header and nav rows wrap.** Use `.o-header` (or `.o-row`): `flex-wrap: wrap`, and `min-width: 0` on its children so a long title shrinks instead of pushing the page wider. A row of links that cannot wrap goes in the drawer shell (above).
12. **Form controls are `max-width: 100%` and 16px.** Under 16px iOS Safari zooms on focus and the page stays zoomed; `base.css` sets `font-size: max(16px, 1rem)` on `input`, `select`, `textarea`.
13. **`img`, `video`, `svg`, `canvas`, `iframe`, `embed`, `object` are `max-width: 100%`.** Give a fixed-size embed an aspect-ratio wrapper rather than a pixel width.
14. **Minimum supported width is 320px.** Nothing may need more. No fixed pixel widths above ~300px on a block; use `min(Npx, 100%)`, `minmax(0, 1fr)` and `flex-wrap`. Grid/flex children that hold long text need `min-width: 0`.
15. **Native controls follow the theme.** `base.css` declares `color-scheme` (`dark`/`light`) on the same selectors as the token modes, so select popups, date pickers and scrollbars match the theme. Classless `select`, `textarea` and text-like `input` get `--o-surface-2` / `--o-text` / `--o-border` / `--o-radius-md` through `:where(...)` (specificity 0, so any app class overrides it); checkbox, radio, range, color, file, hidden and button inputs are left native. Apps adopt it by bumping the kit tag.

16. **Key/value sheets are `.o-facts`, never a two-column table with a `nowrap` label.** `<dl class="o-facts"><div><dt>Label</dt><dd>Value</dd></div>…</dl>` fills as many ~16rem columns as fit (one on a phone), packs short pairs into gaps, and drops a value below its label when they do not fit side by side; `.o-facts__wide` makes a long pair span the row. A table whose `th` is `nowrap` gives the labels their full width in a narrow pane and squeezes the values to one character a line (octopus-router System pane, 2026-11-30). Same family: a table with more than ~3 columns of free text becomes wrapping rows or `.o-table--cards` on phones, and an unbreakable token (an IP, an id, a hash) is a whole chip that wraps as a unit, never a narrow column that breaks it into fragments. The checker warns `nowrap-label`; the overflow checker reports the overlap.
17. **Anything that scrolls must scroll under a finger.** A native scroller does; a library that draws its own scroller may not (xterm.js 6 scrolls on the wheel and its bar, not on a swipe over the text, so a phone could drag the bar but not slide: octopus-router, 2026-11-30). When you embed a terminal, editor, canvas or virtual list, check it with a touch-emulated swipe (Playwright `hasTouch` + CDP `Input.dispatchTouchEvent`; octopus-router `scripts/touch-scroll.mjs` is a working example) and, if it does not move, translate a vertical swipe into the library's own scroll call. Leave taps, long-press and sideways pans to the browser; claim the gesture only after ~10px of movement.
18. **Readable at any size: decide what stays, never squeeze everything.** When there is no room, keep what the person is using at a usable size and fold the rest to something named that opens on a tap (a tab, a strip, a menu). Nothing is drawn too small to read or tap. Two causes to look for: panes or columns sized only in percent (give each a minimum in px and fold the ones that do not fit, last used kept), and a `flex-direction: column` box with a `max-height` whose children lack `flex-shrink: 0`: children with `overflow: hidden` collapse to slivers instead of the box scrolling (octopus-router tool cards, 2026-12-19). Test with more items than fit, not one. octopus-router `scripts/pane-fit.mjs` is the example.
19. **Leave a path to scroll on, and let people undo** (owner, 2026-12-24, after hitting colour sliders by accident while scrolling the keyboard's Theme page). Applies to every app, web and Android, on a phone:
    - **Anything that changes when a finger drags on it takes at most about 60% of the width, on the left**: sliders, colour squares, hue bars, dials, drawing pads, sideways carousels that pick a value. The right side stays free from the top of the page to the bottom, so a thumb can scroll all the way down it.
    - **Text, labels and values may sit in that path.** So may a single typed field (a hex or RGB box beside a small colour picker). A pad, or a stack of full-width sliders, may not.
    - **A control that only needs sideways movement must let an up or down swipe scroll.** On the web that is `touch-action: pan-y` (a native `range` already does it). Only a two-way pad may take the finger at once, which is why it must be small.
    - **Settings that save as you touch them have Undo**, always in reach (pinned, not at the end of the page). One drag is one undo step.
    - A full-screen editor, map or game is the content, not a control in a page, and is exempt.
    The example is octopus-keyboard's Theme page (`SettingsActivity.colourRow`, `slider`, `themeBar`; `core/theme/ThemeHistory.kt`).

20. **Room between things: nothing touches, nothing is cut off** (owner, 2026-12-25: "sometimes elements are almost touching or cut off or not working on phone"). On every page, at 320-412 px:
    - **Siblings are spaced by their container's `gap`**, never by margins on the children (a margin does not survive a wrap: the second row lands flush under the first). Use `.o-cluster`, `.o-stack`, `.o-grid`, or `display: flex/grid` with `gap`. Between two tap targets the gap is at least `--o-space-2` (8px), in both directions, including after a row wraps.
    - **Nothing sits flush against an edge.** The page has the 16px gutter (rule 8); a box that holds text (card, tile, banner, toast, table cell) has inner padding of at least `--o-space-2`, so text never touches its border.
    - **Text is never cut off by its box.** A box that holds text has no fixed `height` with `overflow: hidden`: use `min-height`. When truncation is the design (a long file name in a list), say it with `text-overflow: ellipsis` or `line-clamp` and give a way to read the rest (the full text on the next screen, or `title`).
    - **A row that runs out of room wraps or folds** (rule 11, rule 18); it does not shrink its gaps to fit.
    - Checked by both checkers: the static one warns `fixed-height-clip`; the overflow checker lists tap targets closer than 8px (`crowded`) and text cut off by its own box (`cut off`), and fails on them with `--strict`.
21. **No bare links** (owner, 2026-12-27). A link that stands on its own is a button (`.o-btn`), a list row or a card: 44px high, with a border or a background, no underline. Say where it goes in plain words ("Edit", "Step 22 of the full guide").
    - **Never show a web address as the words of a link.** Use the name of the page or the site. When a person has to read or type the address, show it as text with a Copy button.
    - Fine as they are: a link inside a sentence, breadcrumbs, the site's own name, the title of a card, links in emails and PDFs.
    - Several in a row: a wrapping row of `.o-btn.o-btn--sm`. A list of places to go: one row each.
    - The checker fails on both (rules `bare-link` and `bare-url`), in every repo, through the pre-push hook. It reads the source, so it cannot see links built in script or "Label: link" lines: look at those yourself. On purpose: a comment with `layout-ok: bare-link` on that line or the one above.

### Checking it: the static checker

`bin/octopus-check-layout.mjs <dir...>` reads an app's `*.css` and templates (`.html`, `.ejs`, `.jsx`, `.tsx`; inline `<style>` too) with no browser and no dependencies. **Errors** (exit 1): a viewport meta that is not `width=device-width, initial-scale=1, viewport-fit=cover` (`initial-scale=1.0` is accepted), `maximum-scale` / `user-scalable=no` / a fixed `width=`, `word-break: break-all`. **Warnings** (look at each; `--strict` fails on them): `100vh` with no `dvh`, negative margins of 8px or more, `width`/`min-width` above 300px without `max-width: 100%`, fixed grid tracks summing over 320px, **a grid with an `auto` track beside a flexible one** (the auto track takes its max-content width and can squeeze the other column to nothing, so name and detail draw on top of each other; place every child in an explicit column, or stack on phones), `white-space: nowrap` on text blocks, `nowrap` on a `th`/`dt` label column (`nowrap-label`, rule 16), a fixed `height` with `overflow: hidden` on a text box (`fixed-height-clip`, rule 20), inputs under 16px, Tailwind `w-[Npx]` above 300, and (for an app that does not link the kit's `base.css`) any of rules 1-7 missing everywhere. A deliberate use is silenced with a comment `layout-ok: RULE` (CSS, or HTML for the viewport rules) on the line or the one above. `--json`, `--ignore RULE,RULE`.

### Checking it: the overflow checker

`bin/octopus-check-overflow.mjs` loads each URL in headless Chromium at 320, 360, 390 and 412 px wide (mobile emulation, device pixel ratio 3) and fails if the page is wider than the screen.

```sh
node node_modules/octopus-kit/bin/octopus-check-overflow.mjs https://example.net/ http://localhost:3000/
node bin/octopus-check-overflow.mjs --widths 320,390 --json <url>
```

It reports `scrollWidth > device width` per width (mobile Chromium widens the layout viewport to fit overflowing content, so `innerWidth` alone would hide it), plus the elements whose right edge passes the viewport (selector, right edge, width), and, per width, **text that overlaps other text** (two text-bearing elements, neither inside the other, whose text boxes cross by more than 2px both ways; this is what a squeezed column looks like, and `scrollWidth` cannot see it). It also lists, per width, **tap targets closer than 8px** to a neighbour in the same row or column (`crowded`; a link inside a sentence, a control inside its label and anything off the screen are left out) and **text cut off by its own box** (`cut off`: `overflow` hidden or clip, content bigger than the box, no ellipsis or line clamp), for rule 20. It exits 1 on any overflow or overlap, and also on crowding or cut-off text with `--strict`; 2 if the browser cannot be started. Options: `--widths a,b,c`, `--json`, `--settle <ms>` (wait after load, default 500), `--max <n>` offenders per width (default 5), `--strict`. It never logs in: a gated app is checked on the page it serves to an anonymous visitor. For a logged-in page, run it from your own script via `import { checkUrl } from '.../octopus-check-overflow.mjs'` and pass a Playwright page.

`playwright` is an **optional** dependency of the checker, not of the kit: install it (`npm i -D playwright`, then `npx playwright install chromium`) in the app that wants the check. If it is missing, or no Chromium is installed, the script says so and exits 2 rather than reporting a pass. `PLAYWRIGHT_CHROMIUM_PATH` points it at an existing browser binary (needed when the installed Playwright expects a different Chromium revision than the one on disk).

A generated app has this as `npm run check:overflow` (set `CHECK_URL` or pass a URL).
