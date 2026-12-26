# Architecture overview

[中文](overview.md) · **English**

ST-BME is a SillyTavern third-party frontend extension. While a chat is running, it distills the conversation into a **memory graph** (nodes + relations), and before each generation it recalls relevant memories and injects them back into the prompt.

`manifest.json` points to `index.js` (main entry / orchestration layer) and `style.css`.

## Subsystem map

```
index.js              Main entry: event hooks, settings management, flow scheduling, dependency-injection composition root
│
├── graph/            Memory graph data structures, node/relation schema, snapshots, cognition/region/timeline state
├── maintenance/      Write path: extraction, consolidation, compression, hierarchical summaries, smart triggering
├── retrieval/        Read path: hybrid retrieval, graph diffusion, scoring, enhancement, injection formatting
├── vector/           Vector index, direct embedding, vector-space identity, dimension gating
├── sync/             Persistence and sync: IndexedDB/OPFS storage, snapshot contract, control-plane modules
├── prompting/        Prompt building, task presets, regex/world-info/EJS task modes
├── llm/              LLM request wrapper
├── runtime/          Runtime state, settings defaults, identity resolution, injected controllers/factories
├── host/             SillyTavern host adapter (event binding, context, native rendering)
├── ui/               Panel, custom Canvas graph renderer, message-level UI, recall cards
├── ena-planner/      ENA Planner (optional planning subsystem built into BME)
└── native/           Native/WASM acceleration (gradual rollout, fail-open fallback to JS)
```

After this refactor, `index.js` is converging into a **composition root**: it holds a small amount of module-level runtime state and explicitly injects dependencies into the extracted controller modules through `create*Runtime()`. See [`control-plane.md`](control-plane.en.md) and [`../contributing/conventions.md`](../contributing/conventions.en.md) for details.

## Three data paths

ST-BME's runtime can be summarized as three relatively independent paths.

### Write path (conversation → memory graph)

Triggered after an assistant reply lands; distills the new conversation into the graph.

```
Assistant message lands on a floor
  → Auto-extraction plan (enough to trigger? smart trigger?)
  → Build structured extraction input (filter think/analysis etc.)
  → LLM objective extraction + subjective/POV extraction → normalized operations (create/update/delete/link)
  → Write graph nodes and relations (including temporal edges)
  → Post-processing: consolidation/dedup → hierarchical summary → reflection → sleep forgetting → compression
  → Vector sync (generate embeddings for new nodes)
  → Persist to the durable storage layer
```

For algorithm details, see [`../algorithms/extraction.md`](../algorithms/extraction.en.md) and [`../algorithms/consolidation-and-compression.md`](../algorithms/consolidation-and-compression.en.md).

### Read path (user input → injected prompt)

Triggered before generation; recalls relevant memories and injects them.

```
Resolve recall input (override / send intent / trailing user floor of the chat)
  → Reusable persistent recall record? On a hit, skip new retrieval
  → Vector pre-filter (multi-intent splitting + multiple queries)
  → Graph diffusion (PEDSA spreading activation)
  → Hybrid scoring (graph + vector + lexical + importance × time decay)
  → Cognitive boundary filter + optional DPP diversity + optional residual recall
  → Optional LLM reranking
  → Access reinforcement + optional probabilistic recall
  → Injection formatting (bucketed into tables by POV/region)
```

For algorithm details, see [`../algorithms/retrieval.md`](../algorithms/retrieval.en.md) and [`../algorithms/diffusion-and-dynamics.md`](../algorithms/diffusion-and-dynamics.en.md).

### Safety path (protecting existing memory from accidental deletion/overwrite)

Spans both write and read, ensuring that the host's various abnormal states (rendering only the latest N messages, reroll, switching chats, history being edited) never wrongly clear or overwrite the memory graph.

```
History-change detection → deterministically roll back affected committed transactions
Render-slice detection → pause destructive rollback
Restore Lock → block graph mutation and reads during rollback
Persistence identity validation → prevent treating another chat's identity as the current chat
```

See [`control-plane.md`](control-plane.en.md) and [`../features/history-safety.md`](../features/history-safety.en.md) for details.

## Control plane vs. data plane

The core idea of this refactor is to separate **"making decisions" (control plane)** from **"performing side effects" (data plane)**:

- **Control plane**: identity resolution, persistence-confirmation state machine, graph writability gate, vector gate, generation-epoch context / reroll recall reuse. This is pure logic/policy, already extracted into independently testable injected modules.
- **Data plane**: the actual IndexedDB/OPFS/Authority/Luker reads and writes. Still in the orchestration layer, driven by the control plane's decisions.

This boundary is the foundation of fixes for a large number of past bugs (stale pending, not-entered-chat, reroll recalling wrongly, consistency drift). See [`control-plane.md`](control-plane.en.md) for details.

## Full directory structure

```text
ST-BME/
├── index.js                       # Main entry: event binding, flow scheduling, history recovery, persistence coordination
├── manifest.json                  # SillyTavern extension manifest
├── style.css                      # Extension styles
├── package.json                   # Test and development scripts
│
├── graph/                         # Graph data model and domain state
│   ├── graph.js                   # Node/edge CRUD, serialization, migration
│   ├── graph-persistence.js       # Persistence constants, load state, identity aliases
│   ├── schema.js                  # Node and relation schema
│   ├── memory-scope.js            # Objective/subjective scope and spatial regions
│   ├── knowledge-state.js         # Cognitive ownership, visibility, region state
│   ├── story-timeline.js          # Story timeline
│   ├── summary-state.js           # Active summary state
│   └── node-labels.js             # Node display-name utilities
│
├── maintenance/                   # Write path
│   ├── extractor.js               # LLM extraction pipeline
│   ├── extraction-controller.js   # Auto/manual extraction orchestration
│   ├── extraction-success-controller.js # Post-extraction-success orchestration (injected)
│   ├── reroll-recovery-controller.js # Reroll workflow + floor-transaction rollback orchestration (injected)
│   ├── extraction-context.js      # Structured messages and boundary filtering
│   ├── chat-history.js            # Floor identity, reversible journal, and rollback utilities
│   ├── consolidator.js            # Memory consolidation
│   ├── compressor.js              # Compression and forgetting
│   ├── hierarchical-summary.js    # Small summaries and rolled-up summaries
│   ├── smart-trigger.js           # Smart triggering
│   └── task-graph-stats.js        # Task graph statistics
│
├── retrieval/                     # Read path
│   ├── retriever.js               # Recall orchestration
│   ├── shared-ranking.js          # Shared ranking core
│   ├── recall-controller.js       # Recall input and injection control
│   ├── recall-persistence.js      # Message-level recall persistence
│   ├── retrieval-enhancer.js      # Multi-intent, DPP, residual recall
│   ├── diffusion.js               # Graph diffusion
│   ├── dynamics.js                # Hybrid scoring and access reinforcement
│   └── injector.js                # Injection formatting
│
├── prompting/                     # Prompts and task presets
│   ├── prompt-builder.js
│   ├── prompt-profiles.js
│   ├── default-task-profile-templates.js
│   ├── prompt-node-references.js
│   ├── task-regex.js
│   ├── task-worldinfo.js
│   ├── task-ejs.js
│   ├── injection-sanitizer.js
│   └── mvu-compat.js
│
├── llm/                           # LLM request wrapper
│   ├── llm.js
│   └── llm-preset-utils.js
│
├── vector/                        # Vector index and direct Embedding
│   ├── vector-index.js
│   ├── vector-gate.js             # Vector preparation/repair gate policy
│   ├── vector-sync-controller.js  # Vector sync orchestration (injected)
│   └── embedding.js
│
├── runtime/                       # Runtime state and settings
│   ├── identity-resolver.js        # Identity resolution core
│   ├── runtime-state.js
│   ├── conversation-workspace.js   # Current-chat runtime state and task leases
│   ├── recall-input-state.js       # Recall input/intent/trivial-skip state factory
│   ├── reroll-recall-input.js      # Reroll/continue recall input + planner handoff input factory
│   ├── generation-recall-transactions.js # Generation recall transaction lifecycle factory
│   ├── final-recall-injection.js   # Final recall injection resolution factory
│   ├── auto-extraction-defer.js    # Auto-extraction defer/resume factory
│   ├── planner-recall-controller.js # ENA planner recall pipeline (injected)
│   ├── settings-defaults.js
│   ├── generation-options.js
│   ├── planner-tag-utils.js
│   ├── request-timeout.js
│   ├── runtime-debug.js
│   ├── debug-logging.js
│   └── user-alias-utils.js
│
├── sync/                          # Persistence and sync
│   ├── bme-db.js                  # IndexedDB data layer
│   ├── bme-opfs-store.js          # OPFS/sidecar storage
│   ├── bme-sync.js                # Cloud mirror and backup restore
│   ├── conversation-repository.js # chatId → fixed primary-storage binding and lifecycle
│   ├── persistence-reducer.js      # Persistence accepted/queued/pending reducer
│   ├── graph-persistence-io.js     # Graph primary-storage save/load/queue/retry (injected)
│   ├── graph-load-persist.js       # Graph load/persist/authority orchestration (injected)
│   ├── graph-mutation-gate.js      # Graph mutation gate + persistence live-state projection (injected)
│   ├── legacy-graph-importer.js    # One-shot import order for legacy OPFS/IndexedDB/metadata
│   ├── legacy-persistence-repair.js # Safe-repair policy for legacy state
│   ├── graph-snapshot-schema.js    # Durable snapshot contract: frozen top-level keys + tolerant parsing
│   └── graph-snapshot-upgrade.js   # Snapshot upgrade-on-read in-place upgrade chain
│
├── host/                          # SillyTavern host adapter
│   ├── event-binding.js
│   ├── runtime-host-adapter.js
│   ├── st-context.js
│   ├── st-native-render.js
│   └── adapter/
│
├── ui/                            # Panel, custom Canvas graph, and message-level UI
│   ├── panel.html
│   ├── panel.js
│   ├── panel-bridge.js
│   ├── panel-ena-sections.js
│   ├── ui-actions-controller.js
│   ├── ui-status.js
│   ├── message-render-limit.js    # Chat-area rendered-floor limit policy
│   ├── history-notice.js          # History-change notice text
│   ├── graph-renderer.js          # Canvas graph rendering: diagnostics/guards, semantic styles, transient highlights, galaxy initial layout
│   ├── graph-layout-solver.js     # Layout solver; native/worker layout still accelerated via the bridge, with JS fallback
│   ├── graph-native-bridge.js     # Native/worker layout bridge
│   ├── recall-message-ui.js
│   ├── recall-message-ui-controller.js # Recall-card mount/refresh factory (encapsulates timer/observer state)
│   ├── hide-engine.js
│   ├── notice.js
│   └── themes.js
│
├── ena-planner/                   # ENA Planner
├── native/                        # Native/WASM sources and build-artifact related directories
├── vendor/                        # Vendored dependencies
├── lib/                           # Browser-side library files
└── tests/                         # Node regression tests and performance tests
```

## Event hooks

| SillyTavern event | ST-BME behavior |
| --- | --- |
| `CHAT_CHANGED` / `CHAT_LOADED` | Switch conversation identity, load that chat's graph, restore persisted state, and apply hide/render limits |
| `GENERATION_STARTED` | Record the host generation type, and freeze the authoritative user input for fresh normal generations |
| `GENERATION_AFTER_COMMANDS` | Fresh generations build and run a recall transaction; no-new-user generations such as reroll/continue are deferred to the final injection stage |
| `GENERATE_BEFORE_COMBINE_PROMPTS` | Deterministically replay the parent user floor's persistent recall, or complete fallback recall and final injection |
| `MESSAGE_SENT` | Bind this turn's recall and optional ENA plot to the user floor that was just written |
| `MESSAGE_RECEIVED` | After an assistant reply lands, update and schedule the auto-extraction queue |
| Edit / delete / swipe | Detect history changes and recover |
