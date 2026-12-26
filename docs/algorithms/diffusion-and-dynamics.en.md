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
FinalScore = (normGraph×α + normVec×β + normLexical×δ + normImportance×γ) / totalWeight × TimeDecay
```

> Note: the formula in the header comment of `dynamics.js` omits the lexical score; the actual code includes `lexicalScore` (when lexical enhancement is enabled).

### Default weights

| Weight | Default | Signal |
| --- | --- | --- |
| `graphWeight` (α) | 0.6 | Graph-diffusion proximity |
| `vectorWeight` (β) | 0.3 | Vector similarity |
| `importanceWeight` (γ) | 0.1 | Node importance |
| `lexicalWeight` (δ) | 0 (normal recall defaults to 0.18) | Lexical match |

### Normalization

```
normGraph      = clamp(graphScore / 2.0, 0, 1)
normVec        = clamp(vectorScore, 0, 1)
normLexical    = clamp(lexicalScore, 0, 1)
normImportance = clamp(importance / 10.0, 0, 1)
```

### Time decay

```
deltaDays = max(0, (now - createdTime) / milliseconds-per-day)
factor    = 0.8 + 0.2 / (1 + ln(1 + deltaDays))
```

The newer the memory, the closer the decay factor is to 1; the older, the closer to 0.8 (it never decays to 0, leaving a floor).

## Access reinforcement and edge decay

### Access reinforcement (`reinforceAccess`)

For nodes selected by recall:

```
accessCount += 1
importance   = min(10, (importance || 5) + 0.1)
lastAccessTime = now
```

The importance of frequently recalled memories rises slowly — a positive feedback on usage frequency.

### Edge decay (`decayEdgeWeights`, auxiliary)

```
Activated edges:   strength = min(1.0, strength + decayRate × 0.5)
Unactivated edges: strength = max(0.1, strength - decayRate)
Default decayRate = 0.02
```

> Note: this edge-decay helper is not called anywhere in the current main retrieval/write paths; it is a reserved capability.
