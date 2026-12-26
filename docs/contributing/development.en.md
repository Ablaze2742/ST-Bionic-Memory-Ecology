# Local development

[中文](development.md) · **English**

## Install dependencies

```bash
npm install
```

## Common commands

| Command | Purpose |
| --- | --- |
| `npm run check` | Syntax check (serves as a substitute for LSP diagnostics when `typescript-language-server` is unavailable) |
| `npm run test:stable` | Stable test suite (auto-scans `tests/*.mjs`) |
| `npm run test:p0` | P0 main regression |
| `npm run test:persistence-matrix` | Persistence matrix (p0 + runtime-history + graph-persistence + indexeddb) |
| `npm run test:index-slicing-ratchet` | Guard that prevents tests from slicing `index.js` |
| `npm run test:runtime-deps` | Dependency-injection completeness guard |
| `npm run build:native:wasm` | Build Native WASM |
| `npm run version:bump-manifest` | Update the manifest version |

For control-plane / data-format specific tests, see [`testing.md`](testing.en.md).

## Full script reference

Control-plane and data-format specific:

```bash
npm run test:identity-resolver
npm run test:persistence-reducer
npm run test:runtime-deps
npm run test:vector-gate
npm run test:generation-context
npm run test:graph-snapshot-schema
npm run test:graph-snapshot-upgrade
npm run test:snapshot-forward-compat
npm run test:luker-snapshot-forward-compat
```

Persistence matrix:

```bash
npm run test:persistence-matrix
```

IndexedDB specific:

```bash
npm run test:indexeddb
```

Native / performance related:

```bash
npm run test:native-layout-parity
npm run bench:graph-layout
npm run bench:persist-delta
npm run bench:persist-load
npm run bench:load-preapply
```

Build Native WASM:

```bash
npm run build:native:wasm
```

Update the manifest version:

```bash
npm run version:bump-manifest
```

## Before committing

At minimum, run:

```bash
npm run check
npm run test:stable
```

When a specific subsystem is involved, additionally run the corresponding targeted tests.

## Branch workflow

- Push feature development to the `dev` branch; do not push directly to `main`.
- When merging a branch with a `manifest.json` version conflict, keep the higher version number.
- The remote `dev` often gets automatic version bumps; handle them per the rule above when merging, and do not force push.

## Environment notes

- `typescript-language-server` is not installed in the current environment; use `npm run check` as a substitute for LSP diagnostics.
- When the git identity is missing, inject the `GIT_AUTHOR_*` / `GIT_COMMITTER_*` environment variables per command; do not change git config.
