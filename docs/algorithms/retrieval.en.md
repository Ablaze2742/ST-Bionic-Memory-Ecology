# Retrieval / recall algorithm

[中文](retrieval.md) · **English**

The core of the read path: before generation, recall the memories relevant to the current user input and inject them into the prompt. This is a multi-stage hybrid pipeline, not a single algorithm.

The runtime entry point is `runRecallController()` (`retrieval/recall-controller.js`), and the core retrieval is `retrieve()` (`retrieval/retriever.js`).

> Note: the header comment of `retriever.js` summarizes it as "three-layer hybrid retrieval", but the actual pipeline has more stages (listed below). This document follows the code's actual behavior.

## Pipeline stages (in order)

```
1. Controller gate and input selection      recall-controller.js
2. Reusable persistent recall? Skip on hit  recall-controller.js
3. retrieve option mapping                  index.js: buildRecallRetrieveOptions
4. Authority candidate pre-filter (optional) retriever.js
5. Vector pre-filter (multi-query/multi-intent) shared-ranking.js: rankNodesForTaskContext
6. Graph diffusion (PEDSA)                  diffusion.js
7. Hybrid scoring                           shared-ranking.js / retriever.js
8. Cognitive boundary filter                retriever.js
9. Cross recall / co-occurrence / residual (optional) retriever.js / retrieval-enhancer.js
10. DPP diversity candidate pool            retriever.js / retrieval-enhancer.js
11. LLM reranking (optional)                retriever.js: llmRecall
12. Access reinforcement + probabilistic recall (optional) retriever.js / dynamics.js
13. Injection formatting                    injector.js: formatInjection
```

## 1-2. Input selection and persistent reuse

Recall input is resolved by priority (`resolveRecallInputController`): override → pending send intent → trailing user floor of the chat → sent user → latest user floor.

The source/type decisions in the controller are kept as small pure helpers: active input source, no-new-user generation type, trusted user-floor source, and persistent-reuse input construction are each tested independently. They only do string normalization and boolean checks; they don't call `retrieve()`, write messages, or touch generation transactions.

**Persistent recall reuse has two paths:**

1. **Main no-new-user path** (`reapplyPersistedRecallBlock`): once reroll / swipe / regenerate / continue is determined to be no-new-user from the host `type`, `GENERATION_AFTER_COMMANDS` does not compute recall; `GENERATE_BEFORE_COMBINE_PROMPTS` directly reads the parent user floor's `message.extra.bme_recall`, verifies the bound text is not stale, and deterministically replays the injection block. On a hit it does not enter transaction / `runRecall` / new retrieval.
2. **Internal reuse in the compute fallback** (`resolveReusablePersistedRecallRecord`): when the main path has no usable record (for example no record or a stale one) and falls back to `runRecallController()`, if the current input matches a persisted user-floor recall record, the controller can reuse the stored injection content, skip new retrieval, and return `llm.status="persisted"`.

After an internal reuse hit, the controller only rewrites the source of this effective recall input to `persisted-user-floor`, and keeps context fields such as the original delivery mode / hook / source candidates; the actual injection, generation count bump, and metadata save are still done by the original path.

A fresh `normal` send still goes through normal input selection and recall computation; the no-new-user parent-floor binding comes from the host generation context, not from guessing off the textarea / send-intent or other input sources (see the reroll invariant in [`../architecture/control-plane.md`](../architecture/control-plane.en.md)).

## 5. Vector pre-filter

`rankNodesForTaskContext()` builds a vector query plan:

- **Context query fusion**: the current user text is fused with recent context into a query.
- **Multi-intent splitting** (`enableMultiIntent`): `splitIntentSegments()` splits the current user text on Chinese and English punctuation and connectives (`顺便|另外|还有|对了|然后|而且|并且|同时`, i.e. "by the way / also / and then / moreover / at the same time"), up to `maxSegments=4` segments, with a minimum segment length of 3.
- **Concurrent multi-query**: vector search is called concurrently for each query, and hits are merged by max score.

## 6. Graph diffusion (PEDSA)

Seeds come from vector hits and exact entity anchors, and spreading activation runs over the graph. For detailed formulas, parameters, and decay, see [`diffusion-and-dynamics.md`](diffusion-and-dynamics.en.md).

## 7. Hybrid scoring

Fuses graph score, vector score, lexical score, and importance, multiplied by time decay. For the formula and weights, see [`diffusion-and-dynamics.md`](diffusion-and-dynamics.en.md).

## 8. Cognitive boundary filter

Two mechanisms:

- **Legacy visibility filter** (`filterByVisibility`): matches `fields.visibility` by character name, enabled only when `enableVisibility && visibilityFilter`.
- **Cognitive memory gate** (`computeKnowledgeGateForNode`): during scoring, computes whether the node is visible to the current perspective, and skips invisible nodes.

At injection time, visibility is also re-applied to objective nodes (`buildScopedInjectionBuckets`).

## 9. Optional enhancements

All are enabled on demand by default (note: `enableCrossRecall` defaults **on** in the app settings, while the other enhancements default off; the code is authoritative):

- **Cross recall** (`enableCrossRecall`): when exact entity anchors exist, connected `event` neighbors are added as diffusion seeds (energy `1.5 × edge.strength`). Narrower in scope than "dual-memory cross retrieval"; it only follows "exact anchor → connected event neighbors".
- **Co-occurrence boost** (`enableCooccurrenceBoost`): builds a co-occurrence index from exact anchors and supplementary vector anchors, and adds a bonus to the graph score.
- **Residual recall** (`enableResidualRecall`, requires direct-embedding mode): NMF novelty analysis + sparse-coding residual, finding novel nodes in the vector space that are "not covered by the existing basis nodes". Parameters: `residualBasisMaxNodes=24`, `residualNmfTopics=15`, `residualNmfNoveltyThreshold=0.4`, `residualThreshold=0.3`, `residualTopK=5`.

## 10. DPP diversity

`enableDiversitySampling` (on by default) uses a greedy DPP (determinantal point process) to select nodes from the candidate pool that are both relevant and mutually diverse, avoiding recalling a pile of near-synonymous nodes.

- Candidate pool size = `min(scoredNodes, max(target, target × dppCandidateMultiplier))`, with `dppCandidateMultiplier=3`.
- Not applied if the candidate count ≤ target, or if any candidate lacks an embedding.
- Greedy selection: quality term `q_i = max(score, 1e-10)^dppQualityWeight` (default `dppQualityWeight=1.0`); iteratively pick the largest diagonal value and do a Cholesky-style update.

## 11. LLM reranking (optional)

`enableLLMRecall` (on by default): hands the candidate node descriptions (short key, type, scope, story time, cognition mode, visibility, fields, score) to the LLM, expecting `selected_keys` / `active_owner_keys` / `active_owner_scores` back. On invalid/empty/failed output, it falls back to the top-scoring candidates.

Candidate pool size `llmCandidatePool=30`.

## 12. Access reinforcement and probabilistic recall

- **Access reinforcement** (`reinforceAccessBatch`): selected nodes get `accessCount += 1`, the recall turn is recorded in `accessSeqs`, and `lastAccessTime` is updated; `importance` is no longer changed by recall. See [`diffusion-and-dynamics.md`](diffusion-and-dynamics.en.md).
- **Probabilistic recall** (`enableProbRecall`, off by default): in addition to the selected nodes, take the top 3 by importance from active non-synopsis/rule nodes with `importance >= 6`, and include each additionally with probability `probRecallChance` (clamped to `[0.01, 0.5]`).

> Note: there is no random decision about "whether to run recall" — whether recall runs is determined only by deterministic gates (skipped when there is no graph / not enabled / empty chat / no user input / graph unreadable / history recovery not ready). "Probability" applies only to the injection of extra memories.

## 13. Injection formatting

`formatInjection()` (`injector.js`) assembles the recall result into prompt text in this order:

1. Active summary section (`[Summary - Active Frontier]`)
2. Bucketed sections (if there are scope buckets): character POV / user POV (with a "not character facts" warning) / objective current region / objective global
3. Only when there are no bucketed sections, fall back to the legacy sections `[Memory - Core]` / `[Memory - Recalled]`

Tables are grouped by node type; cells escape pipe characters, replace newlines with spaces, and are truncated to 200 characters. The final injection order is sorted in `buildResult()` by `compareNodeRecallOrderWithContext()`, with a cap of 6 for the global objective bucket and a cap of `maxRecallNodes` (default 8) on selected IDs.

## Key default parameters

> Note the difference between two sets of defaults: in the table below, "retrieve() fallback" is the internal fallback value in `retriever.js` when the caller omits an option; "App settings" is the default actually used by normal recall in `runtime/settings-defaults.js`, mapped into `retrieve()` by `index.js`. Where the two differ, **normal recall follows the App settings column**.

| Parameter | retrieve() fallback | App settings (normal recall) | Meaning |
| --- | --- | --- | --- |
| topK | 20 | `recallTopK` 20 | Number of ranked candidates |
| maxRecallNodes | 8 | `recallMaxNodes` **12** | Cap on final injected nodes |
| diffusionTopK | 100 | 100 | Nodes retained after diffusion |
| llmCandidatePool | 30 | 30 | LLM rerank candidate pool |
| enableLLMRecall | true | true | LLM reranking |
| enableVectorPrefilter | true | true | Vector pre-filter |
| enableGraphDiffusion | true | true | Graph diffusion |
| enableVisibility | (off if unset) | **true** | Visibility filter |
| enableCrossRecall | false | **true** | Cross recall |
| enableProbRecall | false | false | Probabilistic recall |
| enableDiversitySampling | true | true | DPP diversity |

> So the actual final injection cap in normal recall is **12** (not 8), and cross recall and the visibility filter are **on** by default — unless the user changes the settings.
