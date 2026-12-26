# Control plane: identity, persistence, invariants

[中文](control-plane.md) · **English**

This is the most critical part of ST-BME. The bugs that kept recurring in the past — "extraction stuck", "not entered chat", "reroll recalls wrongly", "the consistency audit always reports drift" — almost all stem from state management here. This document records its structure and the **invariants that must be maintained**.

## The root problem (historical background)

In the early implementation, **identity, persistence confirmation, load state, graph writability, vector dirty flags, and recall reuse were all read and written by multiple asynchronous event paths against the same module-level mutable state** (`currentGraph`, `graphPersistenceState`, pending flags, commit markers).

There was no single source of truth, and "making decisions" was not separated from "writing". Every fix patched one of these seams, so each fix surfaced the next bug.

The solution: extract the control plane into **pure-logic / injected modules**, so that whole classes of bugs become structurally impossible.

## Identity resolution

Chat identity is the primary key for all persistence. The problem was never "we picked the wrong key for chatId"; it was "several sources all claimed to be the current identity, and quietly displaced each other".

The identity core lives in `runtime/identity-resolver.js`. It explicitly distinguishes identity into **four semantic categories** that must never substitute for one another:

| Category | Meaning | Source |
| --- | --- | --- |
| **active / current identity** | The host's currently active chat | Only from host context (context integrity / known aliases of hostChatId / hostChatId) |
| **graph-owner identity** | The owner identity carried by the graph itself | Graph meta; used only for validation/recovery |
| **queued identity** | The identity of a queued persistence | Persistence state; used only for validation/recovery |
| **marker identity** | The identity in the commit marker | Commit marker; used only for validation/recovery |

In implementation:

- **active/current** is resolved by the dedicated entry point `resolveCurrentChatIdentityCore()`, which only accepts host-context sources.
- **graph-owner** is resolved by `resolveGraphOwnerIdentityCore()`.
- **queued / marker** have no separate resolution entry points — together with graph-owner, they are read inside **recovery/fallback** aggregations such as `resolveRuntimeGraphFallbackIdentityCore()` / `resolvePersistenceChatIdCore()` (including `persistenceState.queuedPersistChatId` and `persistenceState.commitMarker.chatId`), and used together with the caller's identity-equality check.

What matters is not that "each category has its own function", but that **only the active/current channel can produce "the current chat"; every other channel feeds validation/recovery only and can never be promoted to the active identity**.

**Core invariant:**

> The active identity can only come from host context. graph-owner / queued / marker identities may be used only for validation and recovery, and **must never "quietly" become the current chat**.

This was the root of the "not entered chat" class of bugs: the old code used a "priority lottery" function that accepted a dozen competing sources, and as a result some non-active identity got treated as the active chat. Now active/current has a dedicated entry point, and recovery/fallback identities go through a separate fallback aggregation, leaving no opening for "a non-active identity polluting the active identity".

> Identity is resolved once per operation and passed explicitly, not fetched from globals on demand.

### ConversationSession and async leases

`runtime/conversation-session.js` holds, per chat session, the canonical identity, epoch, current generation, frozen input, and the current round's recall transaction. When the host chatId is promoted to a stable identity by integrity, the same host locator can complete the identity promotion without changing epoch; only a real chat switch increments the epoch and clears generation-epoch state.

Tasks that cross an `await`, a timer, or a background callback capture a session lease at start, and re-validate it before publishing the running graph, updating the UI, or writing host chat-state. The durable layer may continue to complete the initiating chat's detached writes, but once the lease is invalid it must not modify a chat that became active later.

An extraction transaction captures a chat-content fingerprint; a floor rollback captures a structural fingerprint that excludes body text and plugin attachments. The session lease guards against late arrivals across chats, and the structural fingerprint guards against the same chat gaining/losing floors or switching swipes again during an asynchronous rollback; if either is invalidated, the working graph must not be published.

## Persistence-confirmation state machine

The persistence-confirmation logic is consolidated in `sync/persistence-reducer.js` and is a **pure function**: no IO, no graph mutation, no UI side effects.

It turns "has this batch of memory actually been saved?" into a pure computation over `(identity, storage tier, revision, evidence)`. The core invariant:

```
confirmed revision >= queued revision
  and same identity
  and canonical tier (canonical: authority-sql / indexeddb / opfs / luker-chat-state)
  ⟹ pendingPersist must be false
```

> Implementation note: this invariant is **not** covered entirely by any single reducer event. `reducePersistenceStatePatch()` handles the generic `ACCEPTED` / `QUEUED` events; `buildAcceptedPersistenceStatePatch()` clears `pendingPersist` when a canonical tier is accepted (but does not itself check queued revision/identity); the planning logic for "automatic clearing of stale pending" lives in the pure function `planAcceptedPendingClear()` (`sync/legacy-persistence-repair.js`, re-exported via the reducer); **the identity-equality check is done by the caller** (the acceptance path in `index.js`) before the apply function is called. So this invariant = the composition of a pure planner and the caller's identity gate, not a single event transition.

**Derived invariants:**

> A recovery-only tier (`shadow` / `metadata-full` / `runtime-recovery`, etc.) can never advance confirmation state. These are for disaster recovery only and must not be treated as evidence that "the data has been safely persisted".

> When `lastAcceptedRevision >= max(batchRevision, queuedPersistRevision)` and the queued chat matches the current chat, a stale `pendingPersist` flag is cleared automatically.

This solves the bug where "SQL has confirmed rev=2, but pendingPersist lingers and keeps extraction stuck". The reducer makes "stale pending blocks extraction" structurally impossible.

The historical semantic fixes (Phase 2 introducing the invariants, Phase 5 changing call sites to explicit events) are all preserved in that file's header comment.

### Atomic round publication

The extractor and synchronous maintenance only modify a detached working graph. The pending-commit snapshot contains the graph changes, `extractionCount`, processed floor/hash, batch journal, and vector dirty state together; it is published through a single `setCurrentGraph` only after the canonical primary storage confirms. Pending, failure, or a chat switch never partially advances the live graph.

A pending retry must source from the queued chat's own shadow, metadata recovery snapshot, or a same-identity running graph; if none is found, it fails closed. When a retry succeeds, the whole snapshot is published only if the queued chat is still the active chat — it must not patch up just the floor/hash, let alone borrow another chat's `currentGraph`.

## Graph writability gate

`sync/graph-mutation-gate.js` decides "can the graph be modified right now", avoiding wrong writes while loading / recovering / not yet in a chat.

Key decisions (injected impl):

- `ensureGraphMutationReady` — the overall gate before an operation
- `getGraphMutationBlockReason` — the user-facing text explaining why it is paused
- `assertRecoveryHistoryStillCurrent` — during asynchronous recovery, validates both chat identity and the frozen history fingerprint (switching chats, or the same chat changing again, both throw an abort)
- `getGraphPersistenceLiveState` — projects internal state into a panel/debug-readable form

## Vector gate and reroll generation-epoch context

- `vector/vector-gate.js` — the pre-gate for vector preparation/repair; decides skip / repair / blocked / sync.
- `runtime/conversation-session.js` — records the host's `type` for this generation (`normal` / `swipe` / `regenerate` / `continue`, etc.), the parent user floor, the frozen input, and the same-epoch recall transaction.
- `runtime/reroll-recall-input.js` — builds recall input from the generation-epoch context, and stores a single planner turn handoff per chat; it no longer guesses reroll from one-shot markers.
- `retrieval/recall-controller.js` — the recall controller; building input by source/type/persistent reuse is a pure helper, while retrieval execution and injection side effects remain in the controller's hot path.

**Reroll invariant:**

> When an assistant floor is rerolled, if the user floor above is unchanged and a reusable persistent recall record exists, reuse the injection block in the parent user floor's `message.extra.bme_recall`; but the **graph rollback for the rerolled assistant floor must be preserved** (via the existing `onReroll` path).

In other words: the recall injection can be reused, but graph state that should be rolled back still has to be rolled back. The two must not be conflated — this is the core of the "reroll recalls wrongly" fix.

Design discipline: **decouple computation from injection, trust the host's generation type, and don't guess reroll from the input source**. The `type` passed in by `GENERATION_STARTED` / `GENERATION_AFTER_COMMANDS` is the authoritative signal: `swipe`, `regenerate`, and `continue` are no-new-user generations and prefer binding to the persistent recall of the visible user floor above; only `normal` represents new input and needs fresh recall. `MESSAGE_DELETED` during a regenerate epoch is treated only as an expected deletion and does not erase the current round's recall transaction.

The stable path for no-new-user has two stages:

1. `GENERATION_AFTER_COMMANDS` performs no recall computation; it skips directly and defers the work to before-combine.
2. `GENERATE_BEFORE_COMBINE_PROMPTS` first calls `reapplyPersistedRecallBlock`, deterministically replaying the recall block from the parent user floor's `message.extra.bme_recall`; on a hit it returns immediately without entering transaction / `runRecall`. If there is no record or the record is stale, it falls back to the existing transaction + compute compatibility path.

An empty assistant placeholder from an overswipe does not trigger an empty-text rollback/extraction. It only leaves a durable `awaiting-replacement` checkpoint; once the replacement reply arrives, the old graph effects are rolled back deterministically first, then the new reply goes through an independent extraction transaction, and the new epoch still reuses the parent user's persistent recall.

The old recall-transaction mechanism is still kept as infrastructure for fresh normal and fallback compute; it is no longer the only gate for injecting a stored reroll recall.

ENA Planner establishes only a single planner turn handoff, carrying the original input, enhanced input, optional recall, and optional plot together. A fresh normal generation reuses the recall after validating the enhanced input; an empty recall does not block normal recall; reroll does not read this handoff. `MESSAGE_SENT` uses matching evidence from the same generation to bind the recall and `message.extra.st_bme_plot` to the new user floor in one step.

## Replica consistency model

In Authority scenarios there are three stores, which are **not peer version replicas**:

| Store | Role |
| --- | --- |
| Authority SQL | **Canonical primary** |
| Blob checkpoint | Backup replica |
| Trivium | Search replica |

**Invariants:**

> Only Authority SQL has a reliable graph version. When SQL rev > Blob/Trivium rev, the state is "replicas pending sync", **not** "data drift". Restoring from a checkpoint is not recommended while SQL is ahead (that would overwrite newer data with older data).

> When generating a checkpoint, if SQL is the primary storage tier, the Authority SQL snapshot must be the source; if the SQL export fails or is empty, checkpoint generation fails (`authority-sql-checkpoint-source-empty`) and must never fall back to a possibly stale runtime graph.

> Replica sync actions (checkpoint writes, Trivium/vector sync) run independently of each other; one failing does not block the rest.

## Dependency-injection seams

Control-plane modules receive all their dependencies through a `runtime` object, provided by the `create*Runtime()` builders in `index.js`. This carries a hazard: every `runtime.X` that a module "expects" must be provided by the builder, otherwise it blows up at runtime (especially on fallback paths).

`tests/runtime-deps-completeness.mjs` guards this line. See [`../contributing/conventions.md`](../contributing/conventions.en.md) and [`../contributing/testing.md`](../contributing/testing.en.md) for details.
