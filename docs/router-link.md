# An app's connector for Octopus Router

The app describes its connector as data. Router reads it, shows the person what it will do, and draws the pages. **No connector
lives in Router**, so a public Router says nothing about our apps, and a new page needs no Router update.

## Add it to an app

1. Keep one text value for the codes: `store = { get, set }` (a settings row or a file).
2. `const link = kit.createRouterLink({ id, name, prefix, store, gives, make, page, pages })`. `prefix` is three small letters no
   other app uses. Taken: `eea eer` (EE), `fba fbr` (Fab), `cxr` (Cortex), `osk` (Search), `ecr` (Ecom).
3. Before the login: `link.publicRoutes(app)`, and each route Router reads, wrapped in `link.byCode((req, res, who) => ...)`.
4. Behind the login: `link.ownerRoutes(app, { who })`, and a button that calls `POST /api/router/code` and shows
   `<the app's address>/#<code>` once, with Copy.
5. Test: no code and a wrong code get 401, and the code opens nothing else.
6. Write the steps in the README's "Using it" and a row in the vault's `apps/<slug>.md`.

## The description

| Field | What it is |
|---|---|
| `router` | `1`, the version of this format |
| `id`, `name`, `prefix`, `version` | who it is |
| `gives` | one sentence: what the person gets in Router |
| `make` | one sentence: where to make a code |
| `page` | the path of the app's page to open |
| `probe` | a GET that answers 200 only to a good code |
| `pages[]` | up to 8 pages, below |

A page: `id`, `label`, `intro`, `empty`, `get` (a path that answers `{ items: [...] }`), and how to show an item. Each value is
the NAME of a field in the item:

| Field | Shows |
|---|---|
| `item: { id, title, note, badge, group }` | the card. `id` is needed: letters, digits, `-` and `_`, 80 at most |
| `copy: [{ label, at }]` | a text with a Copy button |
| `files: [{ label, path, name, preview }]` | a download; `preview: true` shows a picture or PDF first |
| `links: [{ label, path }]` | opens the app's own page |
| `actions: [{ id, label, path, ask }]` | a button that sends a POST. With `ask`, Router asks that question first |

In `path` and `name`, `{id}` is the item's id. Every path starts with `/` and is on the app's own address: Router refuses anything else.

**An action that costs money, publishes or deletes** belongs on the app's own page. Use a link.
