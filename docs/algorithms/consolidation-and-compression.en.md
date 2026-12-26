# Consolidation, compression, and hierarchical summaries

[中文](consolidation-and-compression.md) · **English**

Three maintenance algorithms in the post-extraction processing chain: memory consolidation/dedup, compression and forgetting, and hierarchical summaries. They keep the graph lean over the long term and prevent unbounded growth.

Implementation: `maintenance/consolidator.js`, `maintenance/compressor.js`, `maintenance/hierarchical-summary.js`.

## Consolidation / dedup (Mem0-style)

Two layers: the auto-consolidation gate + consolidation execution.

### Auto-consolidation gate (`analyzeAutoConsolidationGate`)

Decides whether to trigger consolidation. Default `conflictThreshold = 0.85`. For each new node:

- Candidates = nodes that are active, not archived, not the node itself, and scope/story-time compatible (`canMergeTemporalScopedMemories`)
- If the type is `latestOnly`: do a normalized exact match on `name`/`title` (strip whitespace, collapse spaces, lowercase); a hit triggers, with score 1
- Otherwise: compute the vector top-1 similarity against the scoped candidates; trigger if the score ≥ threshold

Higher-level gating: if the candidate count ≥ `consolidationAutoMinNewNodes` (default 2), run unconditionally; if short of that, run only when the analysis triggers.

### Consolidation execution (`consolidateMemories`)

Requires a valid vector configuration; otherwise it is skipped.

- **Phase 0**: collect active new nodes that have vector text. If fewer than 2, keep all.
- **Phase 1/2**: in direct mode, embed all new nodes with one `embedBatch()`; build the candidate pool from active nodes that have embeddings; find neighbors by local cosine `searchSimilar()` (default `neighborCount=5`).
- **Phase 3**: the LLM makes batch decisions; for each new node it returns `action: keep|merge|skip`, `merge_target_id`, `merged_fields`, `evolution`.
- **Phase 4** apply:
  - `skip`: archive the new node
  - `merge` (target active and compatible): use `merged_fields`, or fill the target's missing fields from the new node; update `seq`/`seqRange`; copy missing storyTime; clear the target's embedding; archive the new node
  - `keep`: keep it; and for evolution, build a `related` edge (strength 0.7), update the neighbor's state/summary, and record `_evolutionHistory`

> Mem0-style exact matching shows up mainly in the same-name instant update for `latestOnly` types and the exact match in the consolidation gate; the broader dedup/merge is "the LLM deciding over vector neighbors", not purely deterministic exact matching.

| Parameter | Default |
| --- | --- |
| `enableConsolidation` | true |
| `consolidationNeighborCount` | 5 |
| `consolidationThreshold` | 0.85 |
| `consolidationAutoMinNewNodes` | 2 |

## Compression (hierarchical)

`compressAll()` runs `compressType()` for every schema type with `compression.mode === "hierarchical"`.

Auto scheduling: `enableAutoCompression` (default true), `compressionEveryN` (default 10, clamped to 1..500); it is scheduled when `extractionCount % everyN === 0`.

Compression window parameters come from each schema type's `compression` configuration:

- `fanIn` (min 2, default 2): how many child nodes each group compresses
- `threshold` (default = fanIn): how large a group must be before it is compressed
- `keepRecentLeaves` (default 0): keep the most recent N leaves uncompressed
- `maxDepth` (default 1): maximum compression level

Compression flow: take the active nodes of a given type and level, sorted by seq → group by POV owner / objective region → skip groups that are too small → have the LLM summarize each batch of `fanIn` nodes into one compressed node (`level + 1`, importance taken as the max of the children, seqRange covering first to last) → archive the children and set `parentId` → migrate external edges to the compressed node (internal edges are ignored).

## Forgetting / sleep cycle

`sleepCycle()` (`compressor.js`). Auto trigger: `enableSleepCycle` (default false) and `extractionCount % sleepEveryN === 0` (default 10).

The unit of time is the chat turn (1 message = 1 turn), not real time: "now" is the latest floor the graph has processed (`graph.lastProcessedSeq`, overridable via `settings.currentTurn`), so leaving a chat for a week does not age memories. With no usable turn, nothing is forgotten.

Skipped: `synopsis`/`rule`/`thread` types, `importance >= 8`, and nodes whose source floor is less than 10 turns old (a grace period, adjustable with `forgetGraceTurns`).

Retention value calculation (`k = recallTurnsPerDay`, default 30):

```
ageTurns       = max(0, nowTurn - node.seq)
recency        = 1 / (1 + log10(1 + ageTurns))
accessFreq     = accessCount / max(1, ageTurns / k)
retentionValue = (importance / 10) × recency × (1 + accessFreq)
```

Nodes with `retentionValue < forgetThreshold` (default 0.5) are archived (not physically deleted).

> Known edge case: `sleepCycle` uses `node.accessCount` directly; if it is uninitialized it evaluates to NaN, so that node is never forgotten (NaN < threshold is false).

## Hierarchical summaries

`runHierarchicalSummaryPostProcess()` (`hierarchical-summary.js`). Enabled by default (`enableHierarchicalSummary !== false`).

### Small summary

`generateSmallSummary()`: threshold `smallSummaryEveryNExtractions` (default 3, clamped to 1..100). When `currentExtractionCount - lastSummarizedExtractionCount >= threshold`, the extraction slice since last time (including the current batch) is summarized into one `synopsis` (80-220 characters), recorded as `level:0, kind:"small", status:"active"`, carrying extractionRange/messageRange/sourceBatchIds and so on.

### Rollup / fold summary

`rollupSummaryFrontier()`: fan-in `summaryRollupFanIn` (default 3, clamped to 2..10). When the number of active summary entries at the same level > fanIn, the first fanIn entries are rolled by the LLM into one higher-level summary (120-260 characters), the source summaries are marked folded, and the new summary is recorded as `level + 1, kind:"rollup"`. This loops until no foldable group remains.

This forms a "small summary → rolled-up summary → higher-level rollup" pyramid, so the distant plot is retained in increasingly condensed form.

| Parameter | Default |
| --- | --- |
| `enableHierarchicalSummary` | true |
| `smallSummaryEveryNExtractions` | 3 |
| `summaryRollupFanIn` | 3 |
| `enableAutoCompression` | true |
| `compressionEveryN` | 10 |
| `enableSleepCycle` | false |
| `forgetThreshold` | 0.5 |
| `sleepEveryN` | 10 |
