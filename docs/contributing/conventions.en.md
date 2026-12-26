# Code conventions

[中文](conventions.md) · **English**

This document records the core patterns established by this refactor and the conventions that must be maintained. Violating them reintroduces bug classes that have already been eliminated.

## Injected controller pattern

The core bug clusters (identity, persistence, loading, vectors, reroll) used to read and write the same module-level mutable globals from multiple asynchronous paths. The fix was to separate "making decisions" (control plane) from "performing side effects" (data plane).

Extracted controller/factory modules follow these rules:

- **Pure logic or injected**: dependencies are passed in through the `runtime` object, with no closing over `index.js`'s module-level state.
- **`index.js` keeps thin delegating shells**: the old function names are kept as thin shells that forward to `*Impl(runtime, ...)`. These shells are real runtime call sites, **not dead code — do not delete them**.
- **State stays in index.js**: module-level state such as `currentGraph` / `graphPersistenceState` / `extractionCount` stays in `index.js` and is injected through accessors.

## Key pitfall: state reassignment

This is where a real bug occurred in Phase 5d; follow it strictly.

`updateGraphPersistenceState()` in `index.js` **reassigns the whole** `graphPersistenceState` object (rather than mutating properties in place). Therefore:

> Controller modules **must not** capture `const state = runtime.getGraphPersistenceState()` once at function entry and then read it repeatedly — after any helper call (`updateGraphPersistenceState` / `queueGraphPersist` / `applyGraphLoadState`), the captured reference is stale.

The correct approach is a live Proxy that reads the live value on every property access:

```js
const graphPersistenceState = new Proxy({}, {
  get(_t, k) { return (runtime.getGraphPersistenceState?.() || {})[k]; },
  set(_t, k, v) { const s = runtime.getGraphPersistenceState?.() || {}; s[k] = v; return true; },
});
```

Likewise: after any `ensureCurrentGraphRuntimeState()` call, `currentGraph` must be re-fetched via `runtime.getCurrentGraph()`, because that call may replace the graph.

The accessors in `index.js` must be live closures: `getGraphPersistenceState: () => graphPersistenceState`, not snapshots.

## Dependency-injection completeness

Every `runtime.X` a module references must be provided by the corresponding `create*Runtime()` builder. `tests/runtime-deps-completeness.mjs` verifies this automatically.

- Adding a new `runtime.X` dependency → update the builder in the same change.
- Computed property access such as `runtime[dynamicKey]` is forbidden (it bypasses static checking, and the guard will error).

See [`testing.md`](testing.en.md) for details.

## Don't slice index.js

Tests directly `import` the real modules, and must never `readFile(index.js)` + slice + `vm.runInContext`. `tests/index-slicing-ratchet.mjs` guards this line. See [`testing.md`](testing.en.md) for details.

## Core invariants that must be maintained

These are fully described in [`../architecture/control-plane.md`](../architecture/control-plane.en.md); here are the ones most easily broken unintentionally:

1. **The active identity comes only from host context**; graph-owner/queued/marker identities are used only for validation/recovery and never become the current chat.
2. **`confirmed revision >= queued revision && same identity && canonical tier ⟹ pendingPersist === false`** — this is composed of the pure planner (`planAcceptedPendingClear` / `buildAcceptedPersistenceStatePatch`) plus the caller's identity gate; don't build a parallel mechanism outside that bypasses it.
3. **Recovery-only tiers (shadow/metadata) can never advance confirmation state.**
4. **When reroll reuses recall, the graph rollback of the rerolled assistant floor must be preserved** — recall reuse and graph rollback are two separate things.
5. **When the vector space is incompatible, return an empty vector result and fall back to graph/lexical recall**, never silently reusing old vectors.
6. **The six top-level snapshot keys are never added to or removed**; evolution goes into meta/state/record fields; readers preserve unknown fields.

## Behavior preservation vs. refactoring

A pure refactor (no behavior change) does not require updating algorithm/feature docs. When algorithm parameters, invariants, or feature boundaries change, update the corresponding docs in `docs/`.

## High-risk changes

For high-risk functions such as `loadGraphFromChat`, `recoverHistoryIfNeeded`, and persistence routing, green tests do not mean behavior fidelity — fallback/error paths are often not covered by tests. Such changes should additionally get a control-flow review (historically, line-by-line review by @oracle caught blockers the tests missed).
