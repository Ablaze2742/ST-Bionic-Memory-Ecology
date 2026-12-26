# ST-BME Documentation

[中文](README.md) · **English**

This is the complete documentation for ST-Bionic-Memory-Ecology (ST-BME). The [`README.en.md`](../README.en.md) at the repository root provides the full product overview, installation, and a quick start; configuration, mechanisms, and maintenance details are expanded here.

- Want to **get the most out of the plugin** (configuration, panel, troubleshooting, storage) → see [`usage/`](#usage--user-manual)
- Want to **understand the internals** (architecture, algorithms, feature mechanisms) or **contribute to maintenance** → see the later sections

## Documentation map

### usage/ — User manual
For users: "how to configure it, how to use it, how to investigate when something goes wrong". They expand on the product overview in the root README. Bilingual (`.md` Chinese / `.en.md` English).

- [`configuration.en.md`](usage/configuration.en.md) · [中文](usage/configuration.md) — Full configuration reference: memory LLM, Embedding, extraction/recall/cognition/maintenance settings, task presets, ENA, hide/render, Native
- [`panel.en.md`](usage/panel.en.md) · [中文](usage/panel.md) — Panel guide: overview, tasks, actions, config, graph areas
- [`troubleshooting.en.md`](usage/troubleshooting.en.md) · [中文](usage/troubleshooting.md) — Troubleshooting guide
- [`storage-and-sync.en.md`](usage/storage-and-sync.en.md) · [中文](usage/storage-and-sync.md) — Data storage, cloud mirror, compatibility fallback, persistent recall cards

### architecture/ — Architecture and control plane
Cross-file structure, data paths, and invariants. This content changes slowly and is the entry point for understanding "why it is organized this way".

- [`overview.en.md`](architecture/overview.en.md) · [中文](architecture/overview.md) — Subsystem map + the three data paths (write/read/safety) + full directory structure + event hooks
- [`control-plane.en.md`](architecture/control-plane.en.md) · [中文](architecture/control-plane.md) — Identity resolution, persistence state machine, invariants that must be maintained
- [`storage-and-formats.en.md`](architecture/storage-and-formats.en.md) · [中文](architecture/storage-and-formats.md) — Storage tiers, snapshot contract, forward-compatibility discipline
- [`server-integration.en.md`](architecture/server-integration.en.md) · [中文](architecture/server-integration.md) — Three-mode Authority integration, automatic downgrade/upgrade, capability probing
- [`agent-memory-vnext.md`](architecture/agent-memory-vnext.md) — Agent memory architecture: the two runtime modes (Workflow / Agent) over one memory authority (English only)

### algorithms/ — Algorithm internals
"How it's computed" for the core algorithms: parameters, formulas, thresholds. Written from the actual code, with key file locations noted.

- [`retrieval.en.md`](algorithms/retrieval.en.md) · [中文](algorithms/retrieval.md) — Hybrid retrieval: vector pre-filter + graph diffusion + LLM reranking + multi-intent/DPP/residual
- [`extraction.en.md`](algorithms/extraction.en.md) · [中文](algorithms/extraction.md) — LLM extraction pipeline: messages → structured → graph write → temporal edges
- [`diffusion-and-dynamics.en.md`](algorithms/diffusion-and-dynamics.en.md) · [中文](algorithms/diffusion-and-dynamics.md) — Graph diffusion (PEDSA) + hybrid scoring + access reinforcement/decay
- [`consolidation-and-compression.en.md`](algorithms/consolidation-and-compression.en.md) · [中文](algorithms/consolidation-and-compression.md) — Memory consolidation/dedup + compression and forgetting + hierarchical summaries
- [`vector-and-embedding.en.md`](algorithms/vector-and-embedding.en.md) · [中文](algorithms/vector-and-embedding.md) — Vector-space identity + batch embedding + dimension gating

### features/ — Feature breakdown
For each user-facing feature: "what it does, how to use it, where its boundaries are".

- [`memory-model.en.md`](features/memory-model.en.md) · [中文](features/memory-model.md) — Node types, relation types, objective/subjective layering, story timeline
- [`recall-cards.en.md`](features/recall-cards.en.md) · [中文](features/recall-cards.md) — Persistent recall cards
- [`history-safety.en.md`](features/history-safety.en.md) · [中文](features/history-safety.md) — History-change recovery, render-limit protection, Restore Lock
- [`hide-and-render.en.md`](features/hide-and-render.en.md) · [中文](features/hide-and-render.md) — Hiding old floors and render limits
- [`ena-planner.en.md`](features/ena-planner.en.md) · [中文](features/ena-planner.md) — ENA Planner
- [`native-acceleration.en.md`](features/native-acceleration.en.md) · [中文](features/native-acceleration.md) — Native/WASM gradual-rollout acceleration

### contributing/ — Contributing and maintenance
How to develop, how to test, and the conventions that must be followed.

- [`development.en.md`](contributing/development.en.md) · [中文](contributing/development.md) — Build, test, and check commands; branch workflow
- [`testing.en.md`](contributing/testing.en.md) · [中文](contributing/testing.md) — Test categories, ratchet guardrails, dependency-injection guard
- [`conventions.en.md`](contributing/conventions.en.md) · [中文](contributing/conventions.md) — Injected controller pattern, invariants that must be maintained
- [`product-contract.md`](contributing/product-contract.md) — Product contract for the core refactor: externally observable behavior that must keep passing (English only)

## Maintenance principles (important)

The biggest enemy of documentation is rot. This directory follows three anti-rot rules:

1. **The closer to the code, the slower the rot.** API details of a single function stay in the module's header comment (changing the code naturally changes it), and are not copied here. This directory only holds "cross-file algorithm principles, invariants, and feature behavior".
2. **Don't write content that goes stale as soon as something changes.** Avoid descriptions like "what line N of some function does"; when algorithm docs cite file locations, they describe "which algorithm lives in which file", not line by line.
3. **When behavior changes, update the corresponding doc.** When algorithm parameters, invariants, or feature boundaries change, update this directory; a pure refactor (no behavior change) usually doesn't require touching the docs.

## Bilingual convention

- **Chinese is the source; English follows.** `.md` is the authoritative Chinese version and `.en.md` is the English translation. When changing a doc, change the Chinese `.md` first, then sync the corresponding `.en.md`.
- Current English coverage: the root `README` and all docs under `docs/` (`usage/` / `architecture/` / `algorithms/` / `features/` / `contributing/`). `architecture/agent-memory-vnext.md` and `contributing/product-contract.md` are written in English to begin with and have no Chinese version.
- An English file always links to the English sibling (`.en.md`) of any other doc; English-only docs are linked directly.
