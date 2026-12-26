# Vectors and embedding

[中文](vector-and-embedding.md) · **English**

Vectors set the floor of recall quality. This document describes the embedding path, vector-space identity, and dimension gating — especially how, when "switching the embedding model changes the dimension", the system avoids crashing and avoids misusing old vectors.

Implementation: `vector/embedding.js`, `vector/vector-index.js`, `vector/vector-space.js`, `vector/vector-gate.js`.

## Where embedding runs

> Embedding runs on the client (browser) by default: `embeddingTransportMode` defaults to `"direct"` (connecting directly to a third-party embedding URL). The other value is `"backend"` (via the host backend proxy).

Third-party custom URLs are first-class: OpenAI-compatible `/v1/embeddings`, one-api, new-api, litellm, vLLM, llama.cpp, Ollama bridges, and so on. Authority does not generate embeddings; it only stores/searches vectors.

## Batch embedding

`embedBatch()` (`vector/embedding.js`):

- Chunks by `embeddingBatchSize=10` by default (configurable, max 100)
- Direct mode sends chunked OpenAI-compatible `/embeddings` requests, `input: string[]`, with `encoding_format: "float"`
- Backend mode sends chunked `/api/vector/embed`, `texts: string[]`
- **Chunk-failure fallback**: if a whole chunk fails, it degrades to per-item `embedText`
- **Partial-result fallback**: if the returned vectors contain null/missing items, only the missing items are retried, not the whole chunk
- `AbortError` keeps propagating upward (not swallowed)

HTTP errors (400/401/403/429/502, etc.) are thrown with their status code and response body, rather than being swallowed into a generic "returned empty result" error — so users see the real provider error (for example 403 for insufficient balance).

## Vector-space identity (vectorSpaceId)

Switching the embedding model changes the vector dimension and semantic space. If a new model's query vector were silently compared against an old model's stored vectors, the result would be garbage.

> `vectorSpaceId` is computed jointly from the provider type, embedding mode, normalized API URL, model name, and observed dimension — **not from the model name alone**. The API key is not part of the computation.

See `deriveVectorSpace(config, observedDim)` in `vector/vector-space.js` for the implementation.

## Local vector manifest

The direct/custom-URL path maintains a local vector manifest recording `vectorSpaceId`, `observedDim`, model, and status.

> Vector search is gated by manifest compatibility: when the dimension or vector space doesn't match, it marks things stale/dirty and returns an empty vector result, letting recall fall back to graph/lexical recall — **never silently reusing incompatible old vectors**.

This guarantees that when a user switches models, what they see is "memories aren't lost, the search index is being rebuilt", rather than wrong recall results or the illusion of "data loss".

## Dimension gating

`vector/vector-gate.js` decides the action before vector preparation/repair: skip / repair / blocked / sync.

When the direct model/source/collection changes, the old `node.embedding` is no longer treated as clean and usable. Authority search is also gated by manifest compatibility when the BME apply/manifest capability is enabled.

## Server-side vector apply

When the Authority `/bme/vector-apply` is enabled:

> BME sends `vectorSpaceId` and `observedDim` in the payload (top level + per-item metadata). DOA validates vectorSpaceId/observedDim consistency per batch, rejects mixed dimensions, and returns typed validation errors. On failure/404/old DOA, it falls back to the old Authority Trivium path or local.

The protocol identity fields have a strict division of labor: BME node ids are sent only as `externalId` / `nodeId` / `payload.nodeId`; `id` is reserved for Trivium's internal numeric id, and BME never puts a string node id into the top-level `id`. Edge relations use the Trivium public-reference shape: `src/dst = { externalId, namespace }`, resolved to internal ids by Authority.

Search requests must also carry `namespace` / `collectionId` / `chatId`. If Authority returns hits carrying a namespace, BME conservatively filters out results that don't belong to the current namespace; when an old backend returns no namespace, results are still kept, to avoid breaking compatibility excessively.

## Connection test

`testVectorConnection()` tests the **real batch-embedding path** (through `embedBatch`), not a single short text — because the root cause of "test passes but actual embedding fails" was that the test only covered a single short text while runtime used batched long text.

- The test uses the transport mode selected in the form (direct/backend), and is not hijacked by Authority's automatic primary path
- Backend mode probes both `/api/vector/embed` (batch embedding) and `/api/vector/query` (vector-store health)
- Authority mode first generates batch vectors with the embedding provider, then checks the Trivium stat (avoiding the implication that Authority generates embeddings)

## Background vector-sync coalescing

Background vector-sync tasks are coalesced through `runtime/vector-sync-coalescer.js`:

- Ranges are merged for the same chat + model scope
- At most one pending task is kept during an active sync
- Stale tasks are skipped on chat switch
- Pending state is rolled back when the queue rejects

This avoids the amplification problem of "every edit/reroll produces an independent task and the serial FIFO queue piles up".

## Key default parameters

| Parameter | Default | Meaning |
| --- | --- | --- |
| `embeddingTransportMode` | direct | Embedding transport mode (direct = connect directly / backend = host backend proxy) |
| `embeddingBatchSize` | 10 (max 100) | Batch chunk size |
| `encoding_format` | float | Direct OpenAI-compatible request |
