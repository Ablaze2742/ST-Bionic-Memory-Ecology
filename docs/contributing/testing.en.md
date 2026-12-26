# Testing

[中文](testing.md) · **English**

ST-BME's tests are Node regression tests (`tests/*.mjs`), automatically discovered and run by `npm run test:stable`. This document describes the test categories and the key guardrails.

## Test categories

| Category | Examples | What they test |
| --- | --- | --- |
| Control plane | `identity-resolver` / `persistence-reducer` | Identity resolution, persistence state-machine invariants |
| Data format | `graph-snapshot-schema` / `graph-snapshot-upgrade` / `snapshot-forward-compat` | Snapshot contract, tolerant parsing, forward-compat round trips |
| Persistence | `graph-persistence` / `indexeddb-*` | Graph persistence, IndexedDB snapshot/delta/hydrate |
| Retrieval/recall | the relevant parts of `p0-regressions`, `recall-controller-helpers`, `recall-reroll-reuse`, `trivial-user-input` | Recall source determination, reroll reuse, injection |
| Vector | `vector-gate` / `vector-connection-probe` / `vector-sync-coalescer` | Vector gate, connection probe, background sync coalescing |
| Native | `native-layout-parity` / `native-rollout-matrix` | Native/JS consistency, rollout gating |
| Guardrails | `index-slicing-ratchet` / `runtime-deps-completeness` / `i18n-user-visible-ratchet` | See below |

## Guardrail 1: no slicing index.js (ratchet)

Historically, some regression tests used `readFile(index.js)` + marker-string slicing + `vm.runInContext` to test internal functions. This tightly coupled `index.js` to byte offsets, repeatedly caused `X is not defined` sandbox crashes, and blocked any `index.js` refactoring.

All of that logic has since been extracted into controller/factory modules that can be directly `import`ed.

> `tests/index-slicing-ratchet.mjs` guards this line: if any test file reads the text of `index.js`, CI fails. The allowlist (ALLOWLIST) is now empty, and can only shrink, never grow.

**So: new tests must directly import the real modules and inject dependencies, and must never slice `index.js`.**

## Guardrail 2: dependency-injection completeness guard

The extracted controller modules get their dependencies through a `runtime` object, provided by the `create*Runtime()` builders in `index.js`. If a module uses `runtime.someDep` but the builder forgot to provide it, it blows up only at runtime (especially on fallback paths) — and the tests may still be green. This is exactly a real bug that happened historically.

> `tests/runtime-deps-completeness.mjs` scans the direct `runtime.X` references in the three sync control-plane modules, compares them with the keys provided by the corresponding builder, and fails on a missing injection, reporting the module/builder/missing key.

Validated module/builder pairs:

| Module | builder |
| --- | --- |
| `sync/graph-persistence-io.js` | `createGraphPersistenceIoRuntime` |
| `sync/graph-load-persist.js` | `createGraphLoadPersistRuntime` |
| `sync/graph-mutation-gate.js` | `createGraphMutationGateRuntime` |

> Computed property access such as `runtime[dynamicKey]` is forbidden — it bypasses the static completeness check, and the guard errors out directly. When adding a new `runtime.X` dependency, the corresponding builder must be updated in the same change.

See [`conventions.md`](conventions.en.md) for details.

## Guardrail 3: frontend i18n user-visible-text ratchet

The frontend Chinese/English i18n translates only the UI, not prompts, memory nodes, chat content, or persisted data. To keep already-migrated UI files from regaining hard-coded Chinese buttons/Toasts/confirms, this was added:

> `tests/i18n-user-visible-ratchet.mjs` scans only the already-migrated UI files and intercepts obvious user-visible patterns: `toastr.*("Chinese text")`, `confirm("Chinese text")`, `textContent = "Chinese text"`, Chinese buttons in `innerHTML`, Chinese in `title/placeholder/aria-label`, and so on.

This is not a repo-wide ban on Chinese: Chinese docs, comments, test fixtures, prompt/model/data modules, and `i18n/zh-CN.js` are all outside this rule. When adding user-visible text, add a catalog key and render it through `t("...")` / `data-i18n` / keyed status.

## Important test files

- **`tests/p0-regressions.mjs`** — the main regression collection, covering key paths of extraction, recall, recovery, and UI.
- **`tests/recall-controller-helpers.mjs`** — the recall controller's pure source/type/persistent-reuse input helpers.
- **`tests/runtime-history.mjs`** — message hash, history dirty, recovery state.
- **`tests/message-render-limit.mjs`** — chat-area render limit and render-slice history protection.
- **`tests/graph-persistence.mjs`** — basic graph persistence behavior.
- **`tests/identity-resolver.mjs` / `tests/persistence-reducer.mjs`** — the identity-resolution core and the persistence accepted/queued/pending state machine.
- **`tests/runtime-deps-completeness.mjs`** — checks that every `runtime.X` dependency of the injected controller modules is provided by the corresponding builder.
- **`tests/i18n-user-visible-ratchet.mjs`** — checks that already-migrated UI files do not gain new hard-coded Chinese user-visible text.
- **`tests/graph-snapshot-schema.mjs` / `tests/snapshot-forward-compat.mjs`** — durable snapshot contract, tolerant parsing, and real-storage forward-compat round trips.
- **`tests/indexeddb-persistence.mjs`** — IndexedDB snapshot, delta commit, hydrate.
- **`tests/indexeddb-sync.mjs`** — cloud sync and conflict merging.
- **`tests/native-rollout-matrix.mjs`** — Native rollout switches and threshold migration.
- **`tests/task-profile-migration.mjs`** — task preset migration.

## Known environment limitations

- `tests/indexeddb-migration.mjs` and similar need IndexedDB test dependencies; they may fail in some Node environments where these are missing, which is not a code problem.
- `typescript-language-server` is not installed; use `npm run check` as a substitute for LSP diagnostics.
