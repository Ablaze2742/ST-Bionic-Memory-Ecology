# Memory model

[中文](memory-model.md) · **English**

ST-BME's memory is a graph: **nodes** are memory units, and **relations** (edges) connect them. This document describes node types, relation types, and two cross-cutting mechanisms: objective/subjective layering and the story timeline.

The node/relation schema is defined under `graph/` and can be extended by task presets.

## Node types

Common types (the schema definition is authoritative):

| Type | Meaning |
| --- | --- |
| `event` | Event: something that happened at a point in time |
| `pov_memory` | Perspective memory: a character's cognition/memory from their own viewpoint |
| `thread` | Thread: a plot line spanning multiple events |
| `synopsis` | Synopsis: a global or segment-level summary |
| `reflection` | Reflection: an insight distilled from events |
| `rule` | Rule: setting/constraint memory |
| Entity types | Named entities such as characters, locations, items |

Each node carries `importance` (0-10), `accessCount` (times recalled), `createdTime`, `scope` (ownership range), optional `storyTime`/`storyTimeSpan`, and so on.

Nodes are not physically deleted but **archived** (`archived = true`) — this protects history recovery and auditing.

## Relation types

An edge carries `relation` (relation name), `strength` (0-1), and `edgeType`. The key ones:

| Relation | Description |
| --- | --- |
| `related` | General association (built by default between nodes of the same batch during extraction, strength 0.25) |
| `temporal_update` | Temporal update (a node's state changing over time, default strength 0.95) |
| `updates` | A state-update event pointing to the updated node (strength 0.9) |
| `contradicts` | Contradiction/inhibition (edgeType 255) — in graph diffusion it acts as an **inhibitory edge**, propagating negative energy |

Inhibitory edges are ST-BME's mechanism for handling "contradictory memories": see [`../algorithms/diffusion-and-dynamics.md`](../algorithms/diffusion-and-dynamics.en.md).

## Objective/subjective layering

Memories are layered by "whose perspective", which is the basis of cognitive-boundary filtering during recall:

- **Character POV**: memories of a character's subjective cognition. Grouped by owner at injection time (`[Memory - Character POV: <owner>]`).
- **User POV**: memories from the user's perspective. Injected with a "not character facts" warning (to prevent the model from treating what the user knows as what the character knows).
- **Objective**: facts not bound to a perspective, further split into "current region" and "global".

During recall, the cognitive gate (`computeKnowledgeGateForNode`) decides whether a node is visible to the current perspective, and skips it if not. See "Cognitive boundary filter" in [`../algorithms/retrieval.md`](../algorithms/retrieval.en.md) for details.

## Story timeline

Memories carry "in-story time" (not real time), used to organize them along the plot timeline:

- `event` / `pov_memory`: point-in-time `storyTime`
- `thread` / `synopsis` / `reflection`: time-span `storyTimeSpan`

During extraction, the LLM can supply `batchStoryTime` or operation-level `storyTime`, which is parsed to update timeline segments. Synthetic temporal edges (`temporalLinkStrength=0.2`) give temporally adjacent memories weak connections in graph diffusion.

For story-timeline state see `graph/story-timeline.js`; for cognition/region state see `graph/knowledge-state.js`.
