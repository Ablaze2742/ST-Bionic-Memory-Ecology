# Graph diffusion and dynamic scoring

[中文](diffusion-and-dynamics.md) · **English**

Two core numerical algorithms in the retrieval pipeline: graph diffusion (PEDSA spreading activation) and hybrid scoring (including access reinforcement / time decay).

## Graph diffusion (PEDSA)

Implemented in `retrieval/diffusion.js`, a PEDSA-style spreading activation. This is a simplified single-threaded JS implementation (no Rayon/SIMD; see the file header comment).

### Core formula

```
E_{t+1}(j) = Σ E_t(i) × W_ij × D_decay
```

Energy spreads from seed nodes along edges, decaying at each step.

### Default parameters

| Parameter | Default | Meaning |
| --- | --- | --- |
| `maxSteps` | 2 | Number of diffusion steps |
| `decayFactor` | 0.6 | Decay per step |
| `topK` | 100 | Nodes retained (by absolute energy) |
| `minEnergy` | 0.01 | Lower bound for the energy filter |
| `maxEnergy` / clamp | 2.0 / -2.0 | Energy upper/lower bounds |
| `teleportAlpha` | 0.0 (retrieval path uses 0.15) | PPR-style teleport |
| `inhibitMultiplier` | 2.0 | Inhibitory-edge amplification |

### Seed construction

Seed energy is clamped to `[-2, 2]`, and accumulated for the same ID.

- **Regular recall seeds**: vector hits `energy = score`; exact name/title anchors `energy = 2.0`.
- **Cross/residual seeds**: vector hits, exact anchors 2.0, residual hits by score, event neighbors `1.5 × edge.strength`.

### Diffusion steps

For each outgoing edge of each active node:

- **Forward propagation**: `propagated = energy × strength × decayFactor × (1 - teleportAlpha)`
- **Inhibitory edge** (edge type 255): `propagated = -|energy| × strength × decayFactor × inhibitMultiplier`

The values are accumulated into the next step's energy, clamped, and filtered by `|energy| >= minEnergy`. When `teleportAlpha > 0`, PPR-style teleport is applied to the initial seeds: `teleported = (1 - teleportAlpha) × current + teleportAlpha × seedEnergy`. Dynamic pruning keeps the top K by absolute energy.

### Ranking

`diffuseAndRank()` keeps only positive-energy nodes and outputs `{nodeId, energy}` in descending energy order (ties broken by nodeId).

### Synthetic temporal edges

Diffusion uses `buildTemporalAdjacencyMap()` to inject temporal links. By default `enableTemporalLinks=true` and `temporalLinkStrength=0.2` — giving temporally adjacent memories weak connections, which helps diffusion along the timeline.

## Hybrid scoring

Implemented in `retrieval/dynamics.js`.

### Formula

```
FinalScore = (normGraph×α + normVec×β + normLexical×δ + normImportance×γ + priming×ε) / totalWeight × TimeDecay
```

> Note: the formula in the header comment of `dynamics.js` omits the lexical score; the actual code includes `lexicalScore` (when lexical enhancement is enabled).

### Default weights

| Weight | Default | Signal |
| --- | --- | --- |
| `graphWeight` (α) | 0.6 | Graph-diffusion proximity |
| `vectorWeight` (β) | 0.3 | Vector similarity |
| `importanceWeight` (γ) | 0.1 | Node importance |
| `lexicalWeight` (δ) | 0 (normal recall defaults to 0.18) | Lexical match |
| `primingWeight` (ε) | 0 (defaults to 0.1 once priming is enabled) | ACT-R priming score (see below) |

### Normalization

```
normGraph      = clamp(graphScore / 2.0, 0, 1)
normVec        = clamp(vectorScore, 0, 1)
normLexical    = clamp(lexicalScore, 0, 1)
normImportance = clamp(importance / 10.0, 0, 1)
```

### Time decay

```
deltaDays = max(0, (t - node.seq) / k)        // k = recallTurnsPerDay; by default 30 turns count as one "day"
factor    = 0.8 + 0.2 / (1 + ln(1 + deltaDays))
```

The newer the memory, the closer the decay factor is to 1; the older, the closer to 0.8 (it never decays to 0, leaving a floor). Decay is counted in chat turns, not real time: leaving a chat for a week does not make memories older. Only when the current turn is unavailable does it fall back to the old wall-clock formula (`timeDecayFactor`).

## Access reinforcement, priming, and link learning

> The unit of time is the **chat turn**: one SillyTavern message (floor) = 1 turn, with user and AI messages counted separately. `node.seq` is the floor a node came from; the "current turn" is `chat.length` at recall time (falling back to `graph.lastProcessedSeq + 1`).

### Access reinforcement (`reinforceAccess`)

For nodes selected by recall:

```
accessCount += 1
lastAccessTime = now          // display only
accessSeqs.push(t)            // once per turn, most recent 30 kept
```

`importance` stays the value the extraction LLM assigned and is **no longer** raised by recall (the old +0.1 per recall leaked into active forgetting, compression, and probabilistic recall). A node without `accessSeqs` uses its own `seq` as its first exposure. Nodes pulled in by probabilistic recall are also recorded when priming is enabled.

### Base-level activation (ACT-R, optional)

When `recallEnablePriming` (default false) is enabled, hybrid scoring gains one priming term:

```
B_i = ln Σ_k (t - s_k + 1)^(-d)        // s_k = accessSeqs; entries with s_k > t are ignored; d defaults to 0.5
priming = 1 / (1 + e^{-(B + 1)})       // logistic centred at -1, squashed to 0–1
```

`primingWeight` (default 0.1) enters both numerator and denominator of the weighted average; a node with no valid exposure gets priming = 0. Typical values: recalled every turn for the last 10 turns B≈1.61 → 0.93; recalled once 1 turn ago B≈-0.35 → 0.66; 100 turns ago → 0.21; 1000 turns ago → 0.08.

> Risk: recall raises B and a higher B wins more recalls, so over a long chat a few memories can crowd out the rest. If the same few memories show up almost every turn, lower `recallPrimingWeight` or raise `recallPrimingDecay`.

### Link learning (Hebbian, optional)

When `recallEnableLearnedLinks` (default false) is enabled, at the end of each recall, two selected nodes that are already joined by an active link give that link a separate `learned` strength:

```
learned    = min(1, learned × λ^(t - learnedSeq) + η)    // η = 0.02, λ = 0.995
learnedSeq = t
effective  = min(1, strength + learned × λ^(t - learnedSeq))
```

- The original `edge.strength` (set on purpose by the extraction LLM) is never modified; diffusion uses the effective strength when it builds the adjacency map.
- Decay is lazy (computed by turns when a link is read), so no pass over all links is needed. `learned` halves in about 138 turns.
- `contradicts` inhibitory edges (edgeType 255) and invalidated edges are skipped.

### Edge decay (`decayEdgeWeights`, legacy helper)

```
Activated edges:   strength = min(1.0, strength + decayRate × 0.5)
Unactivated edges: strength = max(0.1, strength - decayRate)
Default decayRate = 0.02
```

> Note: this function is still in the code but the main retrieval/write paths do not call it — it would weaken every unactivated link on each call, including the `updates` (0.9) and `temporal_update` (0.95) links the extraction LLM set on purpose. Link learning replaces it with the separate `learned` field.

### Rollback

A floor rollback (`rollbackBatch`) drops `accessSeqs` entries past the change point and clamps `learnedSeq` to it; the `learned` magnitude itself cannot be undone step by step. A full rebuild re-extracts every memory and loses all recall history.
