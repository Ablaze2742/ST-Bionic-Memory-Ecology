# Native / WASM acceleration

[中文](native-acceleration.md) · **English**

ST-BME provides Rust/WASM acceleration for several compute-intensive operations, rolled out gradually and fail-open by default (on failure it falls back to JS automatically). This document describes what is accelerated, how it is gated, and how it falls back.

Implementation: `native/stbme-core/` (Rust source), `vendor/wasm/stbme_core.js` (JS wrapper), `ui/graph-native-bridge.js`, and the native gate in `sync/bme-db.js`.

## What is accelerated

| Operation | Native hook | Threshold (native used only when reached) |
| --- | --- | --- |
| **Graph layout** | `solve_layout` | nodes ≥ 280 or edges ≥ 1600 |
| **Persistence delta build** | `build_persist_delta*` | records ≥ 20000 and structural delta ≥ 600 and serialized chars ≥ 4000000 |
| **Snapshot hydrate/load** | `build_hydrate_records` | records ≥ 30000 |

> Not accelerated: embedding and recall graph diffusion. Embedding goes through the API/direct path in `vector/`; diffusion is pure JS (`retrieval/diffusion.js`). Note that `host/st-native-render.js` is not a WASM accelerator; it is ST's native template/macro rendering helper.

## Fail-open fallback

Core flags:

- `nativeEngineFailOpen: true` (default) — on native failure, fall back to JS without raising an error
- `graphNativeForceDisable: false` (default) — globally disable native

Fallback logic:

- **Graph layout**: when the worker is unavailable, fail-open returns skipped so the renderer runs JS layout; only strict mode (fail-open false) throws `native-failed-hard`.
- **Persistence delta**: when native preload/build fails and fail-open is on, log a warning and use the JS delta.
- **hydrate**: likewise, when native is unavailable and fail-open is on, use JS hydrate.

When `graphNativeForceDisable` is true, layout, hydrate, and persistence delta all skip native attempts.

## Gradual rollout

The settings file explicitly marks this area as "gradual rollout". Migration is done through `nativeRolloutVersion`:

- Current `NATIVE_ROLLOUT_VERSION = 2`
- Persisted version < 1: migrate to enable the native layout/delta/hydrate defaults
- Persisted version < 2 and the hydrate threshold is the old value 12000: update to 30000
- Then set `nativeRolloutVersion = 2`

This migration lets existing users upgrade smoothly to the new defaults, while preserving a user's manual opt-out (anything manually turned off is not overwritten by the migration).

## WASM core module

The JS wrapper `vendor/wasm/stbme_core.js`:

- First tries the wasm-pack artifacts (`./pkg/stbme_core_pkg.js` + `.wasm`)
- On failure, uses the global fallback loader `globalThis.__stBmeLoadRustWasmLayout`
- Exposes status through `getNativeModuleStatus()`

Exposed functions: `solveLayout()`, `installNativePersistDeltaHook()` (installs `__stBmeNativeBuildPersistDelta`), `installNativeHydrateHook()` (installs `__stBmeNativeHydrateSnapshotRecords`), `getNativeModuleStatus()` / `resetNativeModuleStatus()`.

Rust exports: `solve_layout`, `build_persist_delta` / `_compact` / `_compact_hash`, `build_hydrate_records`.

The bridge mode `persistNativeDeltaBridgeMode` (default `json`) controls the delta transport format; `hash` mode takes the compact-hash path.

## Tests

- `tests/native-layout-parity.mjs` — the mean absolute difference between native layout results and JS layout stays within a threshold (ensuring native and JS compute the same thing).
- `tests/native-rollout-matrix.mjs` — migration, option normalization, and per-operation threshold gating (boundary values such as 279/280, 29999/30000).

## Panel controls

The panel shows native status (globally disabled / auto-try by threshold, fail-open / strict), and binds switches and threshold inputs such as `graphNativeForceDisable`, `nativeEngineFailOpen`, `graphUseNativeLayout`, `persistUseNativeDelta`, and `loadUseNativeHydrate`. When something goes wrong, native can be force-disabled from the panel.
