# octopus-kit

Shared base for the octopus app suite: design tokens and per-app accents, framework-agnostic
UI CSS, server helpers (build stamp, app gate, health routes, optional cross-app integration),
the `octopus.json` app manifest, and a scaffold for new apps.

Delivery is a hybrid (see `docs/delivery.md`):

- **Browser-side UI** (tokens, theme-boot, UI CSS, `blocks/`) is served live from
  `https://kit.octopustechnology.net/v0/`. A kit release updates every app with no app redeploy.
- **Server-side logic** (`octopus-kit/server`) is pinned by tag in each app, installed from the
  codeload tarball (no git binary, no registry token):

```json
"octopus-kit": "https://codeload.github.com/Octopus-Security/octopus-kit/tar.gz/refs/tags/v0.6.0"
```

Not `github:Octopus-Security/octopus-kit#...`: npm resolves that with `git`, which `node:alpine`
images do not have. `scripts/bump-kit.mjs` moves every consumer to a new tag together.

Every integration is optional: an app works on its own, and lights up features when its
partners are present.

## Run it

```sh
node --test                          # the whole suite (the sqlite tests skip themselves if sequelize/sqlite3 are not installed)
node scripts/build-tokens.mjs        # regenerate tokens/tokens.css, tokens/accents.css, docs/preview.html
node scripts/build-channel.mjs --check   # build the live channel into a temp dir and validate it
node scripts/release.mjs             # dry run of a release (checks and plan only)
```

## Map

- `tokens/`: `tokens.json` and `accents.json` are the sources; `tokens.css` and `accents.css` are GENERATED from them (a test fails if they drift). `accents.cjs` validates the per-app accent registry and allocates a free one (`nextFreeAccent`). `aliases/<cluster>.css` maps an app family's legacy variable names onto `--o-*`. `theme-boot.js` applies the saved theme before paint.
- `ui/`: framework-agnostic CSS served to apps. `base.css` (reset, body, layout and text rules), `components.css`, `layout.css` (shell, drawer, breakpoints), `dialog.css` and `dialog.js` (themed dialogs). Only `--o-*` tokens, no literal colours.
- `blocks/`: browser-side web components (`o-shell`, `o-copy`, `o-dropzone`), each a self-contained ES module. See `blocks/README.md` for the rules.
- `server/`: CommonJS, zero runtime dependencies, passed an Express or Fastify app rather than requiring one. `server/index.js` is the export list; one file per helper (`build-stamp`, `app-gate`, `health`, `internal`, `user-data`, `suite`, `llm`, `layout`, `prefs`, `kit-assets`, `sqlite`, `static`, `safeguards`, `testing`). Described in `docs/server.md`.
- `brand/`: the favicon-pack format and the `brandHead` helper (`docs/brand.md`).
- `manifest/`: the `octopus.json` app manifest schema and validator (`docs/manifest.md`).
- `bin/`: command-line tools (`create-octopus-app`, `octopus-favicon-pack`, `octopus-check-layout`, `octopus-check-overflow`, `octopus-tokenize`: colour literals onto tokens, see docs/theming.md).
- `templates/`: what `create-octopus-app` writes (`node`, `node-ui`, `static`, `common`), as `.tpl` files.
- `scripts/`: `build-tokens.mjs`, `build-channel.mjs` (the published browser files), `release.mjs`, `bump-kit.mjs` (moves every consumer's pin), `check-live.mjs`; `scripts/demos/*.html` are the component fragments behind `docs/preview.html`.
- `channel/`: the Dockerfile, compose file and nginx config of the host that serves the live half.
- `docs/`: one file per area (`components`, `delivery`, `dialog`, `layout`, `theming`, `server`, `scaffold`, ...). `docs/preview.html` is generated.
- `test/`: `node --test`; roughly one file per area.

## Adding things

Two halves reach apps differently (`docs/delivery.md`). Browser files (tokens, `ui/`, `blocks/`) go live when a release is cut with `node scripts/release.mjs --publish` from a clean, up-to-date `main`; merging alone changes nothing in production. Server code (`server/`, `brand/`, `manifest/`, `templates/`) reaches an app only after a new version tag exists AND the app's `package.json` pin is bumped (`node scripts/bump-kit.mjs --status` lists what each app has; `node scripts/bump-kit.mjs --to vX.Y.Z` or `--to <commit>`, which branches and commits in each consumer, and with `--push` opens draft PRs) and the app is rebuilt. Bump `version` in `package.json` for a release; the tag must equal it. Changes to the live half must be backwards compatible: a breaking one needs a new channel.

- **A token.** Edit `tokens/tokens.json`, run `node scripts/build-tokens.mjs`, commit the regenerated CSS and preview. Proved by `test/tokens.test.js` (committed CSS equals generated) and `test/ui.test.js` (every `--o-*` the UI uses is defined).
- **An app accent.** Add the slug to `tokens/accents.json` (let `nextFreeAccent` in `tokens/accents.cjs` choose the colours), then `build-tokens.mjs`. `test/tokens-accents.test.js` enforces distinctness, contrast against the background and distance from success/danger colours, in both modes.
- **A component.** Style in `ui/components.css` (tokens only, 44px targets, hover inside `@media (hover: hover)`); add a demo fragment `scripts/demos/NN-name.html` whose first line is `<!-- title: ... -->`; document it in `docs/components.md`; run `build-tokens.mjs` to refresh `docs/preview.html`. `test/components.test.js` checks that every demo class is styled and documented and appears in the preview; `test/ui.test.js` checks no literal colours.
- **A browser block.** Add `blocks/<name>.js` as a self-contained ES module (rules in `blocks/README.md`); the channel build picks up everything in `blocks/` by itself. `test/channel.test.js` builds the channel and parses every file.
- **A server helper.** Add `server/<name>.js`, export it from `server/index.js`, add a row to the table in `docs/server.md`, and write `test/server-<name>.test.js`. Keep it dependency-free and optional: an app that does not use it must be unaffected. Then tag a release and bump consumers.
- **An alias sheet for an app family.** `tokens/aliases/<cluster>.css`: one `:root` block that only points at defined `--o-*` tokens; add the cluster name to `CLUSTERS` in `test/tokens-aliases.test.js`, which enforces the shape.
- **A scaffold change.** Edit the `.tpl` under `templates/` and `bin/create-octopus-app.mjs`; `test/scaffold.test.js` generates apps and checks them.
