# Extraction algorithm

[中文](extraction.md) · **English**

The core of the write path: after an assistant reply lands, distill the new conversation into graph nodes and relations.

The runtime entry point is the auto-extraction plan `resolveAutoExtractionPlanController()` (`maintenance/extraction-controller.js`), and the core extraction is `extractMemories()` (`maintenance/extractor.js`).

> The header comment of `extractor.js` summarizes it as "Mem0 exact comparison + Graphiti temporal edges + MemoRAG global synopsis". These technique names are sources of inspiration; see below for the actual implementation, parts of which are simpler than the original papers.

## 1. Auto-extraction plan and runtime modes

In Workflow mode, `resolveAutoExtractionPlanController()` decides whether to run:

- Settings enabled, auto-extraction enabled (`extractAutoEnabled=true`)
- Number of pending assistant floors since the last processing
- Optional lag-one policy (`extractAutoDelayLatestAssistant`, default false): delays extraction by one floor, avoiding the newest message that is still changing
- Optional smart trigger (see below)

**Trigger condition**: the pending count reaches `extractEvery` (default 1, i.e. extract on every assistant message), or the smart trigger hits.

Agent mode does not use the fixed cadence, smart trigger, or lag-one scheduling above. Every new assistant reply is handed to the Graph Steward in the background; the Steward first judges whether this batch contains durable information or maintenance needs, then chooses to run the same extraction transaction or to write a reversible no-change checkpoint. `extractAutoEnabled` remains the shared master switch for automatic processing in both modes, and other extraction content, context, prompt, and capability parameters continue to apply too.

### Smart trigger (`smart-trigger.js`)

In Workflow mode, when `enableSmartTrigger` (default false) is enabled, pending messages are scored:

| Signal | Points |
| --- | --- |
| Keyword hits (`DEFAULT_TRIGGER_KEYWORDS`) | `min(2, hit count)` |
| First hit of a custom regex (`triggerPatterns`) | +2 |
| Character switches ≥ 2 | +1 |
| ≥ 2 of `!?！？` | +1 |
| Entity-style regex hit | +1 |

`triggered = score >= max(1, smartTriggerThreshold)` (default threshold 2).

## 2. Building the structured extraction input

`buildExtractionInputContext()` (`extraction-context.js`):

- Normalizes role/content/speaker/sequence number
- **Applies assistant extraction rules first**, then exclusion rules
- **Filters system extraction messages** and content in excluded tags (by default `think,analysis,reasoning` are excluded)
- Discards empty messages
- Builds the raw and filtered transcripts

An optional recent-message cap `extractRecentMessageCap` (default 0 = unlimited). The prompt mode `extractPromptStructuredMode` defaults to `"both"` (options: `transcript` / `structured` / `both`).

## 3. Default two-stage extraction pipeline

Default extraction has no legacy single-request fallback. The same batch of structured input always goes through two LLM stages with narrower responsibilities:

1. **Objective stage** (`extract_objective`): keeps only objective graph operations, such as events, characters, locations, rules, threads, regions, and story time. `pov_memory` and cognition updates in this stage's output are filtered out.
2. **Subjective/POV stage** (`extract_subjective`): keeps only `pov_memory` and cognition updates. Objective nodes, region updates, and batch story time in this stage's output are filtered out.

Only after both stages pass validation are they merged into one commit plan and written to the graph in one go; if the subjective stage fails or its output is invalid, the objective stage is not persisted first. This guarantees that default extraction still keeps the atomic boundary of "one batch, one commit, one persistence".

The legacy `extract` task profile, `extractPrompt`, and the `legacy-single` pipeline have been removed. The default presets keep only `extract_objective` / `extract_subjective`, and the UI exposes only "Objective extraction / Subjective extraction".

## 4. Building the extraction prompt

The two-stage pipeline reuses the same extraction prompt-context building facility, but enters the LLM call with the corresponding task type for each stage. The context layers are:

1. Current conversation (structured + transcript)
2. Graph state context (`buildTaskGraphStats()`, topK 12, diffusionTopK 48, multi-intent on, max text 1200)
3. Active summary (`extractIncludeSummaries !== false`, included by default)
4. Story-time context (`extractIncludeStoryTime !== false`, included by default)
5. Schema definition
6. Cognition enhancement hints

LLM JSON call, maxRetries 2.

## 5. Normalizing LLM operations

The operation array is extracted from several possible container keys, and each operation's `action` / `type` / `nodeId` / `ref` / `links` / `clusters` / `scope` / `storyTime` / `fields` is normalized, along with `cognitionUpdates` / `regionUpdates` / `batchStoryTime`.

## 6. Writing to the graph

Iterate over the normalized operations:

- **create** → `handleCreate()`: creates a new node. For `latestOnly` types, if a node with the same name already exists it is updated directly (one form of Mem0-style exact comparison).
- **update** → `handleUpdate()`: updates the node + temporal edges (see below).
- **delete** → archive (archived, not physically deleted).
- **`_skip`** → ignored.

Links are queued first and applied together after all node operations. Optionally, default `related` edges are built between the nodes changed in this batch (`extractDefaultBatchRelatedEdgeStrength`, default 0.25). In direct-vector mode, embeddings are generated for nodes lacking vectors. Finally, cognition updates, region updates, and batch story time are applied.

## Temporal edges (Graphiti-style)

An update operation triggers temporal handling:

- Invalidate old `updates` edges and old `temporal_update` edges
- If there is a `sourceNodeId` different from the target: create a `temporal_update` edge (`strength` default 0.95, edgeType 0)
- If fields changed: create an `event` node describing the "state update" (importance clamped to `[4, 8]`), and create an `updates` edge from that event node pointing to the updated node (strength 0.9)

In explicit links, `contradicts` maps to an inhibitory edge (edgeType 255, default strength 0.8) — this is the source of inhibitory edges in the diffusion algorithm.

## Story timeline (temporal metadata)

`batchStoryTime` and operation-level `storyTime` are normalized and applied:

- `event` / `pov_memory` use the point-in-time `storyTime`
- `thread` / `synopsis` / `reflection` use the time-span `storyTimeSpan`
- Operation story time parses/updates timeline segments

## Global synopsis (MemoRAG-style)

The legacy `generateSynopsis()`, when there are ≥ 3 active event nodes, summarizes all active events/characters/threads into one `synopsis` node (importance 9.0, within 200 characters).

> Current default post-processing prefers **hierarchical summary** over `generateSynopsis()`. For hierarchical summary, see [`consolidation-and-compression.md`](consolidation-and-compression.en.md).

## 7. Post-processing

`handleExtractionSuccessController()` (`maintenance/extraction-success-controller.js`) handles, in order after a successful extraction: consolidation/dedup → hierarchical summary → reflection → sleep forgetting → compression → vector sync. See [`consolidation-and-compression.md`](consolidation-and-compression.en.md).

## Key default parameters

| Parameter | Default | Meaning |
| --- | --- | --- |
| `extractAutoEnabled` | true | Auto-extraction |
| `extractEvery` | 1 | Workflow mode: extract every N assistant messages |
| `extractContextTurns` | 2 | Number of context turns |
| `extractAutoDelayLatestAssistant` | false | Workflow mode: lag-one delayed extraction |
| `extractPromptStructuredMode` | "both" | Prompt mode |
| `enableSmartTrigger` | false | Workflow mode: smart trigger |
| Excluded tags | think,analysis,reasoning | Filtered out during extraction |
