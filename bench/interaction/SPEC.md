# Interaction benchmark — task authoring spec

This benchmark measures whether **steer** can actually *operate* real web
components the way a real browser can. Every task runs the same action
sequence on **chromium (Playwright, ground truth)** and on **steer (native
engine)**; a task passes on an engine if a post-action assertion evaluated in
that engine's DOM matches the expected value. A task only counts if chromium
passes it (`valid`), so you never penalize steer for a broken task.

## Where things live

- `harness.mjs` — the runner (don't edit unless you own the harness).
- `tasks/<family>.mjs` — task files. **Each file `export default` an array of
  tasks.** They're auto-discovered; never edit `tasks/index.mjs`.
- `pages/<family>/*.html` — self-contained local component pages, served at
  `http://127.0.0.1:<pagePort>/<family>/<file>.html`.

## Task schema

```js
{
  id: "forms-text-basic",           // globally unique, kebab-case, family-prefixed
  category: "forms",                // your family name (groups the report)
  source: { local: "forms/text.html" },   // OR { url: "https://real-site..." }
  actions: [ /* see vocabulary */ ],
  assert: {
    expression: "document.getElementById('out').textContent.trim()", // JS run in the page
    equals: "Hello Ada",            // OR contains / gte / lte / truthy
  },
}
```

The `assert.expression` is evaluated in BOTH engines (steer `/evaluate`,
chromium `page.evaluate`) and must return a JSON-serializable value. Supported
matchers: `equals` (deep-equal via JSON), `contains` (substring), `gte`, `lte`,
`truthy`.

## Action vocabulary (maps to steer `/interact` and Playwright)

Each action is `{ do: "...", <locator>, ...args }`. Locator is ONE of:
`selector` (CSS, preferred), `text`, `role` (+ optional `label` as the
accessible name), `label`, `testId`, `placeholder`, `href`.

| `do` | args | steer | chromium |
|---|---|---|---|
| `fill` | `value` | type `fill` (`text`) | `locator.fill` |
| `type` | `value` | type `type` | `pressSequentially` |
| `click` | — | type `click` | `locator.click` |
| `doubleClick` | — | `double_click` | `dblclick` |
| `hover` | — | `hover` | `hover` |
| `focus` | — | `focus` | `focus` |
| `check` / `uncheck` | — | `check`/`uncheck` | `check`/`uncheck` |
| `select` | `value` | `select` | `selectOption` |
| `press` | `key`, `selector?` | `press` | `press` |
| `scroll` | `amount` | `scroll` | `mouse.wheel` |
| `drag` | `from`, `to` (CSS) | `drag` (`target:{value:to}`) | `dragTo` |
| `upload` | `files` (paths) | `upload` | `setInputFiles` |
| `eval` | `expression` | `/evaluate` | `page.evaluate` |
| `wait` | `ms` | sleep | `waitForTimeout` |

## Rules for good tasks

1. **Deterministic.** Prefer local `pages/<family>/*.html` you author for
   anything flaky, timing-based, or rare (sliders, drag-and-drop, canvas,
   dnd, dual-range). Keep pages self-contained (inline JS/CSS, no network).
2. **Realistic.** Include some `{ url: ... }` tasks against STABLE real sites
   (e.g. the-internet.herokuapp.com, todomvc.com, jqueryui demos, W3Schools
   tryit output pages, framework doc sites). Avoid anti-bot/login-walled/rot-prone
   pages. If a real site flakes, chromium will mark the task invalid and it's
   dropped — that's fine, but prefer stable targets.
3. **Assert the EFFECT, not the input.** Check the DOM state the interaction
   produced (echoed text, count, `aria-expanded`, list length, selected item),
   not just that the value was set.
4. **One concept per task**, but chain actions when a flow needs it
   (fill → click submit → assert result).
5. **Cover breadth AND depth.** Include easy cases and genuinely hard ones
   (dual-handle sliders, drag-to-reorder, nested menus, debounced autocomplete,
   virtualized lists, contenteditable, shadow DOM, iframes).

## How to verify your tasks (do this before finishing)

Build is already done — reuse the prebuilt binary; DO NOT rebuild Rust:

```bash
export STEER_BIN=<MAIN_CHECKOUT>/native/target/release/steer
cd <your-worktree>/bench
node interaction/harness.mjs --only <your-family> \
  --steer-port <PORT> --page-port <PORT+1>
```

Every task must show `chrome=ok` (valid). Report your steer pass rate and,
for each steer FAIL, whether it's a real steer capability gap (keep the task —
it's a valuable finding) or a task-authoring bug (fix it). Aim for 15-30 solid
tasks in your family.
