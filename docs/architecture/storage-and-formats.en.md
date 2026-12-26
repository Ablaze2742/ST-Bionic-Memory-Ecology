# Storage tiers and data formats

[中文](storage-and-formats.md) · **English**

ST-BME's graph data can live in several places, depending on the host environment and server capabilities. This document describes the tiering policy, the snapshot contract, and the forward-compatibility discipline that ensures "changing the format later doesn't require a big migration".

## Storage tiers

| Tier | Purpose | Notes |
| --- | --- | --- |
| **Authority SQL** | Canonical primary | The authoritative store when st-doa/Authority is present; the only tier with a reliable graph version |
| **Luker chat-state** | Host current-chat primary | The primary write target for current-chat state under a Luker host |
| **IndexedDB** | Browser-local primary | Default local storage under regular SillyTavern |
| **OPFS** | Browser-local storage (alternative) | Origin Private File System sidecar |
| **Blob checkpoint** | Backup replica | Backup in Authority scenarios; not a primary |
| **Trivium** | Search replica | Vector search store; not a primary |
| **metadata-full / shadow / runtime-recovery** | Recovery only | Disaster fallback; **can never** advance persistence-confirmation state |

Tier selection is driven by capability probing and needs no manual user configuration. Authority is an enhancement layer and degrades gracefully when absent. See [`server-integration.md`](server-integration.en.md) for details.

**Key design:** Under a Luker host, the full-graph browser mirror is off by default (`cacheStorageTier = none`), to avoid writing a large graph twice into IndexedDB/OPFS. The browser cache is written only when the user explicitly chooses "rebuild local cache".

### Single durable primary and round commit

Each write selects only one durable primary: Authority SQL, Luker chat-state, OPFS, or IndexedDB. Once selected, another storage tier cannot quietly become an "accepted" fallback when the primary write fails; for example, when a Luker primary write fails, a local cache cannot pose as a success, and once Authority has taken over, writes cannot fall back to the browser or Luker. `metadata-full` and shadow may only hold recovery material.

An extraction round puts the graph delta, `extractionCount`, processed floor/hash, batch journal, and vector dirty state into a single pending-commit snapshot. The underlying atomic boundary is provided respectively by an Authority SQL transaction, an IndexedDB transaction, an OPFS WAL→manifest commit, or a Luker sidecar journal→manifest commit. Only after the primary returns `accepted` does this complete snapshot replace the running graph in the current session; on failure or queueing, neither the running graph nor the floor pointers advance.

The commit marker in chat metadata is a recovery anchor after a successful primary write; it is not part of the underlying transaction itself, and cannot substitute for the primary's success result. Async markers, pending retries, and replica tasks are all bound to the chat target at the time they were initiated; after switching chats they may continue to complete the original target's durable write, but must not publish the result to the new chat.

### Cloud Sync replica protocol

Cloud Sync does not take part in the primary-commit confirmation above; it only replicates the IndexedDB / OPFS local primary storage. Authority SQL is already a shared primary, so no second layer of Cloud Sync is applied on top of it. Each publication generates an independent publication id, and maintains one remote head per stable chat identity plus immutable chunks specific to that publication: the complete chunks are written first, then the stable head is overwritten; the head is re-read before and after publishing, and any concurrent replacement that can be observed causes this publication to fail, leaving the local dirty state for a later sync. A publication uses only one backend — Authority Blob or SillyTavern user-files; whichever backend the head was read from, its chunks are read only from that backend, and a manifest/chunk combination across backends is never assembled.

Publication-specific chunks no longer referenced by the old head enter the GC ledger inside the head, retained for 24 hours by default. A new publication never reuses an old publication's file names, so even a competing publication in the window "after the head was re-checked but before the actual delete" cannot re-reference a deleted file. The ledger is not truncated; expired entries are deleted during a later upload or an unchanged auto-sync check, failed entries are kept, and succeeded/404 entries retire on the next successful head publication. Legacy chunk entries without publication-isolation evidence are only retained and are never automatically deleted by the browser. When chunks have been written but head publication fails, the failure path makes a best-effort compensation by known file names and the backend actually written; known chunks that could not be compensated are recorded in browser-local primary storage by chat, head file name, publication, and backend, and a later successful publication first merges them into the remote GC ledger and then reclaims them under the same grace period and re-check rules; this local recovery ledger is not copied into graph snapshots.

A replication task must not damage the local primary in reverse. After an upload completes, the revision confirmation and dirty update must finish within the same transaction / serialized write lock of the local primary storage: if the local copy advanced during the upload, only the older revision actually uploaded is confirmed, and `syncDirty` stays set. Automatic download and merge use an expected-revision gate inside the same transaction/write lock when replacing the local snapshot; a gate mismatch means the local copy just received a new commit, and this remote application must be abandoned. From the moment a merge is written locally until remote publication succeeds, it stays dirty; if publication fails, or a new local commit appears during publication, the merged result must never be mislabeled as synced.

SillyTavern user-files has no list, conditional write, or conditional delete, so unknown historical orphans cannot be safely enumerated, and cross-device races can only be narrowed by the grace period and the head checks before and after operations; the remote semantics are optimistic last-writer-wins, not linearizable transactions. What this device can recover are the known failed files it persistently registered itself, not arbitrary remote orphans. Browser-side deletion uses only the current/old stable heads, their explicit chunk/GC references, and the locally known failure ledger as evidence, and never deletes by prefix guessing.

## Snapshot contract

The top-level structure of a durable snapshot is **frozen** to a fixed set of six keys (implemented in `sync/graph-snapshot-schema.js`):

```
{
  schemaVersion,   // Top-level snapshot layout version
  meta,            // Graph meta information (including meta.schemaVersion etc.)
  nodes,
  edges,
  tombstones,
  state            // Runtime state such as lastProcessedFloor / extractionCount
}
```

> **Invariant: these six top-level keys are never added to or removed.** All future evolution goes into `meta` / `state` / individual record fields — those levels are already tolerant (they preserve unknown fields).

## Forward-compatibility discipline

This is the core mechanism that ensures "ST-BME will never need another v4/v5 big migration". It is **not** an envelope framework or reserved fields; it is a parsing discipline:

### 1. Tolerant parsing (preserve unknown nested fields)

> When a reader meets an unrecognized **nested** field (in meta / state / individual records), it must preserve it, not error, and not discard it.

Current state in detail:
- Node / edge / tombstone records: cloned as whole objects, so unknown fields are naturally preserved.
- `meta`: spread and preserved; `meta.schemaVersion` already exists.
- **Top level: frozen to six keys; unknown top-level keys are dropped** — the top level is the contract layer, and adding a top-level key is a contract violation (`normalizeGraphSnapshotShape` returns only these six keys).

> **So the evolution rule is: never add top-level keys; put new fields into `meta` / `state` / record objects, which is where round-tripping is guaranteed.**

Rationale: if reader code crashes on, or drops, an unrecognized nested field, then **any** field change forces a migration; if it ignores and preserves unrecognized nested fields as-is, then all later changes are **additive**, older versions reading newer data still don't crash, and there's never a need to change namespaces or do a big move. This is an approach validated over decades by protocols such as protobuf. Freezing the top level and evolving only through nesting is the boundary of this discipline.

### 2. Add only, never remove

> New fields are always optional; never delete a field and never change the meaning of an existing field.

That way data written by a newer version is still readable by older versions, and vice versa.

### 3. In-place upgrade (upgrade-on-read)

Implemented in `sync/graph-snapshot-upgrade.js`, wired into the real load path `buildGraphFromSnapshot`.

> When an old `schemaVersion` is read, it is upgraded one step at a time in memory before use, and written back in the new version on the next save. Monotonic, idempotent, and data newer than the current version is never rewritten downward.

The current snapshot layout version is the first one and the upgrade chain is empty, but the framework and the rules are in place — changing the format later is just "adding one upgrade step", not a move.

### About the Luker sidecar

A Luker checkpoint stores the complete serialized graph (`serializeGraph`), and unknown node/edge fields are preserved — so the graph body is tolerant when going through Luker. The envelope metadata on the sidecar (manifest statistics, checkpoint meta-info) is normalized with a whitelist **on purpose**: those are recomputable runtime metrics, not the graph itself, and can be rebuilt if lost.

## Graph content version vs. snapshot layout version

Note the distinction between two version numbers:

- **`GRAPH_VERSION`** (inside `graph/`): the version of the graph's **content structure**, with its own v2→v9 migration chain, governing the evolution of node/relation semantics.
- **`schemaVersion`** (snapshot top level): the version of the durable snapshot **layout**, governing the evolution of "the envelope shape stored on disk".

The two are independent. The forward-compatibility discipline in this document concerns the latter (the snapshot layout).
